const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(plain, stored) {
  if (!stored) return false;
  if (!stored.includes(':')) {
    return String(plain) === String(stored);
  }
  const [salt, key] = stored.split(':');
  const hashBuf = crypto.scryptSync(String(plain), salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (hashBuf.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, keyBuf);
}

const { getDb, saveDb, queryAll, queryOne } = require('./database');
const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'connected2026';
const TTL_MS = 30 * 60 * 1000;
const MAX_DIST_M = 2000;
const MAX_MEDIA_CHARS = 3.2 * 1024 * 1024; // ~2.2 MB file asli dalam bentuk Base64

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..')));

// Memori sementara untuk typing indicator, sesi token, dan anti-spam
const typingStatus = new Map();
const lastActive = new Map(); // userId -> timestamp terakhir aktif
const sessions = new Map(); // token -> userId
const rateBuckets = new Map(); // ip -> { count, resetAt }

function markUserActive(userId) {
  if (userId) lastActive.set(Number(userId), Date.now());
}

function isUserOnline(userId) {
  const ts = lastActive.get(Number(userId));
  return !!(ts && Date.now() - ts < 35000); // aktif jika berinteraksi dalam 35 detik terakhir
}

function createSessionToken(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, Number(userId));
  return token;
}

function getAuthUserId(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return token ? sessions.get(token) || null : null;
}

// Middleware anti-spam ringan (maks 180 request per menit per IP)
function rateLimiter(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    bucket = { count: 0, resetAt: now + 60000 };
    rateBuckets.set(ip, bucket);
  }
  bucket.count++;
  if (bucket.count > 180) {
    return res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi sebentar.' });
  }
  next();
}
app.use('/api/', rateLimiter);

// Cek apakah request berasal dari sesi user yang memiliki role === 'admin' atau x-admin-key
async function isAuthorizedAdmin(req, db) {
  const key = req.headers['x-admin-key'] || req.query.adminKey || '';
  if (key === ADMIN_KEY) return true;

  const authId = getAuthUserId(req);
  if (authId) {
    const u = queryOne(db, 'SELECT role, status FROM users WHERE id = ?', [authId]);
    if (u && u.role === 'admin' && u.status === 'active') return true;
  }
  return false;
}

async function requireAdmin(req, res, next) {
  const db = await getDb();
  if (!(await isAuthorizedAdmin(req, db))) {
    return res.status(401).json({ error: 'Akses admin ditolak. Silakan login ulang.' });
  }
  next();
}

function ensureSchema(db) {
  let changed = false;
  try { db.run('ALTER TABLE users ADD COLUMN avatar_url TEXT'); changed = true; } catch (e) {}
  try { db.run("ALTER TABLE connections ADD COLUMN status TEXT DEFAULT 'accepted'"); changed = true; } catch (e) {}
  try { db.run('ALTER TABLE connections ADD COLUMN created_at INTEGER'); changed = true; } catch (e) {}
  try { db.run('ALTER TABLE messages ADD COLUMN media_url TEXT'); changed = true; } catch (e) {}
  try { db.run('ALTER TABLE messages ADD COLUMN media_type TEXT'); changed = true; } catch (e) {}
  try { db.run('ALTER TABLE users ADD COLUMN location_updated_at INTEGER'); changed = true; } catch (e) {}

  // Pastikan password akun admin memakai connected2026
  const adminRow = queryOne(db, "SELECT id, password FROM users WHERE role = 'admin'");
  if (adminRow && !verifyPassword('connected2026', adminRow.password)) {
    db.run('UPDATE users SET password = ? WHERE id = ?', [hashPassword('connected2026'), adminRow.id]);
    changed = true;
  }

  const nullRows = queryAll(db, 'SELECT rowid AS rid FROM connections WHERE created_at IS NULL OR created_at = 0 ORDER BY rowid ASC');
  if (nullRows.length > 0) {
    const baseTs = Date.now() - 86400000;
    nullRows.forEach((r, idx) => {
      db.run('UPDATE connections SET created_at = ? WHERE rowid = ?', [baseTs + (idx * 60000), r.rid]);
    });
    changed = true;
  }

  if (changed) saveDb();
}

function isUserTypingTo(senderId, receiverId) {
  const ts = typingStatus.get(`${senderId}_${receiverId}`);
  if (!ts) return false;
  if (Date.now() - ts > 4000) {
    typingStatus.delete(`${senderId}_${receiverId}`);
    return false;
  }
  return true;
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 99999;
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// Format profil lengkap untuk pemilik akun sendiri
function formatUser(db, row) {
  if (!row) return null;
  const ints = queryAll(db, 'SELECT interest_name FROM user_interests WHERE user_id = ?', [row.id]).map(r => r.interest_name);
  const { password, ...safeRow } = row;
  return {
    ...safeRow,
    avatar_url: row.avatar_url || '',
    ints
  };
}

// Format profil publik untuk orang lain (sembunyikan koordinat GPS persis & email)
function formatPublicUser(db, row) {
  const u = formatUser(db, row);
  if (!u) return null;
  const { lat, lng, email, ...publicFields } = u;
  return publicFields;
}

/* === HALAMAN UTAMA === */
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'index.html'));
});

/* === AUTH & USER === */
app.post('/api/auth/register', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const { name, email, password } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Nama, email, dan kata sandi wajib diisi' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'Kata sandi minimal 6 karakter' });
  }

  const exists = queryOne(db, 'SELECT id FROM users WHERE LOWER(email) = LOWER(?)', [email]);
  if (exists) return res.status(409).json({ error: 'Email sudah terdaftar' });

  const hashed = hashPassword(password);
  db.run(
    'INSERT INTO users (name, email, password, role, status) VALUES (?, ?, ?, ?, ?)',
    [name.trim().slice(0, 50), email.trim().slice(0, 80), hashed, 'user', 'active']
  );
  const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
  saveDb();

  const user = formatUser(db, queryOne(db, 'SELECT * FROM users WHERE id = ?', [id]));
  const token = createSessionToken(id);
  res.status(201).json({ user, token });
});

app.post('/api/auth/login', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const { email, password, checkOnly } = req.body;
  const row = queryOne(db, 'SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [(email || '').trim()]);

  if (!row) return res.status(404).json({ error: 'Akun tidak ditemukan' });
  if (row.status === 'suspended') {
    return res.status(403).json({ error: 'SUSPENDED', user: { id: row.id, name: row.name, status: row.status } });
  }

  if (checkOnly) {
    return res.json({ status: row.status, user: { id: row.id, name: row.name, status: row.status } });
  }

  if (!password || !verifyPassword(password, row.password)) {
    return res.status(401).json({ error: 'Email atau kata sandi salah' });
  }

  if (!String(row.password).includes(':')) {
    db.run('UPDATE users SET password = ? WHERE id = ?', [hashPassword(password), row.id]);
    saveDb();
  }

  const token = createSessionToken(row.id);
  res.json({ user: formatUser(db, row), token });
});

app.put('/api/users/:id', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const id = Number(req.params.id);
  const authId = getAuthUserId(req);
  if (authId && authId !== id) {
    return res.status(403).json({ error: 'Tidak diizinkan mengubah profil pengguna lain' });
  }

  const existing = queryOne(db, 'SELECT * FROM users WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'User tidak ditemukan' });

  const { name, age, gender, city, bio, ints, avatar_url } = req.body;
  const nextAvatar = avatar_url !== undefined ? String(avatar_url).slice(0, 250000) : (existing.avatar_url || '');

  db.run(
    `UPDATE users SET name = ?, age = ?, gender = ?, city = ?, u = ?, bio = ?, avatar_url = ? WHERE id = ?`,
    [
      (name ?? existing.name).trim().slice(0, 50),
      age !== undefined ? age : existing.age,
      gender !== undefined ? String(gender).slice(0, 20) : existing.gender,
      city !== undefined ? String(city).slice(0, 50) : existing.city,
      ((city !== undefined ? String(city).slice(0, 50) : existing.u) || 'Pengguna Connected'),
      bio !== undefined ? String(bio).slice(0, 200) : existing.bio,
      nextAvatar,
      id
    ]
  );

  if (Array.isArray(ints)) {
    db.run('DELETE FROM user_interests WHERE user_id = ?', [id]);
    ints.slice(0, 15).forEach(tag => {
      const cleanTag = String(tag).trim().slice(0, 24);
      if (!cleanTag) return;
      db.run('INSERT OR IGNORE INTO interests (name) VALUES (?)', [cleanTag]);
      db.run('INSERT OR IGNORE INTO user_interests (user_id, interest_name) VALUES (?, ?)', [id, cleanTag]);
    });
  }

  saveDb();
  const updated = formatUser(db, queryOne(db, 'SELECT * FROM users WHERE id = ?', [id]));
  res.json({ user: updated });
});

app.delete('/api/users/:id', async (req, res) => {
  const db = await getDb();
  const userId = Number(req.params.id);
  const authId = getAuthUserId(req);
  const isAdmin = await isAuthorizedAdmin(req, db);
  if (!isAdmin && authId && authId !== userId) {
    return res.status(403).json({ error: 'Tidak diizinkan menghapus akun lain' });
  }

  db.run('DELETE FROM user_interests WHERE user_id = ?', [userId]);
  db.run('DELETE FROM connections WHERE user_a = ? OR user_b = ?', [userId, userId]);
  db.run('DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?', [userId, userId]);
  db.run('DELETE FROM users WHERE id = ?', [userId]);
  saveDb();
  res.json({ success: true });
});

/* === LOKASI & DISCOVER (PRODUCTION GPS) === */
app.post('/api/users/:id/location', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const userId = Number(req.params.id);
  const authId = getAuthUserId(req);
  if (authId && authId !== userId) {
    return res.status(403).json({ error: 'Akses ditolak' });
  }

  const { lat, lng } = req.body;
  if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ error: 'Koordinat GPS tidak valid' });
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Rentang koordinat di luar batas bumi' });
  }

  const now = Date.now();
  db.run('UPDATE users SET lat = ?, lng = ?, location_updated_at = ? WHERE id = ?', [lat, lng, now, userId]);
  saveDb();
  const updated = queryOne(db, 'SELECT location_updated_at FROM users WHERE id = ?', [userId]);
  res.json({ success: true, location_updated_at: updated ? updated.location_updated_at : now });
});

app.get('/api/discover/:userId', async (req, res) => {
  const db = await getDb();
  const userId = Number(req.params.userId);
  const me = queryOne(db, 'SELECT * FROM users WHERE id = ?', [userId]);
  if (!me) return res.status(404).json({ error: 'User tidak ditemukan' });

  const now = Date.now();
  if (me.lat == null || me.lng == null || !me.location_updated_at || now - me.location_updated_at >= TTL_MS) {
    return res.json({ expired: true, location_updated_at: me.location_updated_at || null, people: [] });
  }

  const others = queryAll(
    db,
    `SELECT * FROM users 
     WHERE id != ? 
       AND role = 'user' 
       AND status = 'active'
       AND lat IS NOT NULL 
       AND lng IS NOT NULL
       AND location_updated_at IS NOT NULL
       AND (? - location_updated_at) < ?`,
    [userId, now, TTL_MS]
  );

  const nearby = others
    .map(o => ({
      ...formatPublicUser(db, o),
      d: haversineMeters(me.lat, me.lng, o.lat, o.lng)
    }))
    .filter(p => req.query.all === '1' || p.d <= MAX_DIST_M)
    .sort((a, b) => a.d - b.d);

  res.json({ expired: false, location_updated_at: me.location_updated_at, people: nearby });
});

/* === KONEKSI & NOTIFIKASI (ACCEPT / DECLINE) === */
app.get('/api/connections/:userId', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const uId = Number(req.params.userId);
  const rows = queryAll(db, 'SELECT * FROM connections WHERE user_a = ? OR user_b = ?', [uId, uId]);

  const connections = [];
  const outgoing = [];
  const incoming = [];

  rows.forEach(r => {
    const status = r.status || 'accepted';
    const isSender = Number(r.user_a) === uId;
    const peerId = isSender ? Number(r.user_b) : Number(r.user_a);
    const peer = formatPublicUser(db, queryOne(db, 'SELECT * FROM users WHERE id = ?', [peerId]));
    if (!peer) return;

    if (status === 'accepted') {
      connections.push(peer);
    } else if (status === 'pending') {
      if (isSender) outgoing.push(peer);
      else incoming.push(peer);
    }
  });

  res.json({ connections, outgoing, incoming });
});

app.post('/api/connections', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const userId = Number(req.body.userId);
  const targetId = Number(req.body.targetId);
  const authId = getAuthUserId(req);
  if (authId && authId !== userId) {
    return res.status(403).json({ error: 'Akses ditolak' });
  }
  if (!userId || !targetId || userId === targetId) {
    return res.status(400).json({ error: 'Target tidak valid' });
  }

  const existing = queryOne(
    db,
    'SELECT * FROM connections WHERE (user_a = ? AND user_b = ?) OR (user_a = ? AND user_b = ?)',
    [userId, targetId, targetId, userId]
  );

  if (existing) {
    if ((existing.status || 'accepted') === 'accepted') {
      return res.json({ success: true, status: 'accepted' });
    }
    if (Number(existing.user_a) === targetId && existing.status === 'pending') {
      db.run("UPDATE connections SET status = 'accepted', created_at = ? WHERE user_a = ? AND user_b = ?", [Date.now(), targetId, userId]);
      saveDb();
      return res.json({ success: true, status: 'accepted' });
    }
    return res.json({ success: true, status: 'pending' });
  }

  db.run(
    "INSERT INTO connections (user_a, user_b, status, created_at) VALUES (?, ?, 'pending', ?)",
    [userId, targetId, Date.now()]
  );
  saveDb();
  res.status(201).json({ success: true, status: 'pending' });
});

app.patch('/api/connections/respond', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const userId = Number(req.body.userId);
  const senderId = Number(req.body.senderId);
  const action = req.body.action;
  const authId = getAuthUserId(req);
  if (authId && authId !== userId) {
    return res.status(403).json({ error: 'Akses ditolak' });
  }

  if (!userId || !senderId || !['accept', 'decline'].includes(action)) {
    return res.status(400).json({ error: 'Parameter tidak valid' });
  }

  if (action === 'accept') {
    db.run(
      "UPDATE connections SET status = 'accepted', created_at = ? WHERE user_a = ? AND user_b = ?",
      [Date.now(), senderId, userId]
    );
    saveDb();
    return res.json({ success: true, status: 'accepted' });
  } else {
    db.run(
      'DELETE FROM connections WHERE user_a = ? AND user_b = ?',
      [senderId, userId]
    );
    saveDb();
    return res.json({ success: true, status: 'declined' });
  }
});

app.get('/api/notifications/:userId', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const uId = Number(req.params.userId);

  const pairs = queryAll(
    db,
    'SELECT rowid AS rid, * FROM connections WHERE user_a = ? OR user_b = ? ORDER BY COALESCE(created_at, 0) DESC, rowid DESC',
    [uId, uId]
  );

  let updated = false;
  const connectNotifs = pairs.map((p, idx) => {
    const status = p.status || 'accepted';
    const isSender = Number(p.user_a) === uId;
    const peerId = isSender ? Number(p.user_b) : Number(p.user_a);

    if (status === 'pending' && isSender) return null;

    const peer = formatPublicUser(db, queryOne(db, 'SELECT * FROM users WHERE id = ?', [peerId]));
    if (!peer) return null;

    let ts = Number(p.created_at);
    if (!ts || Number.isNaN(ts)) {
      ts = Date.now() - 86400000 - (idx * 60000);
      db.run('UPDATE connections SET created_at = ? WHERE user_a = ? AND user_b = ?', [ts, p.user_a, p.user_b]);
      updated = true;
    }

    return {
      id: `conn_${status}_${p.user_a}_${p.user_b}`,
      pId: peerId,
      peer,
      type: status === 'pending' ? 'connect_request' : 'connect',
      status,
      ts
    };
  }).filter(Boolean);

  if (updated) saveDb();
  res.json({ notifications: connectNotifs });
});

/* === CHAT, UNREAD BADGE & TYPING INDICATOR === */
app.post('/api/typing', (req, res) => {
  const { senderId, receiverId, isTyping } = req.body;
  if (!senderId || !receiverId) return res.status(400).json({ error: 'Invalid' });
  const key = `${Number(senderId)}_${Number(receiverId)}`;
  if (isTyping) typingStatus.set(key, Date.now());
  else typingStatus.delete(key);
  res.json({ success: true });
});

app.get('/api/chats/:userId', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const uId = Number(req.params.userId);
  markUserActive(uId);
  const allMsgs = queryAll(
    db,
    'SELECT * FROM messages WHERE sender_id = ? OR receiver_id = ? ORDER BY created_at DESC',
    [uId, uId]
  );

  const seenPeers = new Set();
  const chats = [];
  for (const m of allMsgs) {
    const peerId = m.sender_id === uId ? m.receiver_id : m.sender_id;
    if (seenPeers.has(peerId)) continue;
    seenPeers.add(peerId);

    const partner = queryOne(db, 'SELECT * FROM users WHERE id = ?', [peerId]);
    if (partner) {
      const unreadRow = queryOne(
        db,
        'SELECT COUNT(*) AS cnt FROM messages WHERE sender_id = ? AND receiver_id = ? AND seen = 0',
        [peerId, uId]
      );
      const previewText = m.text
        ? m.text
        : (m.media_type === 'video' ? '🎥 Video' : (m.media_type === 'image' ? '📷 Foto' : ''));

      chats.push({
        partner: formatPublicUser(db, partner),
        lastMessage: previewText,
        lastFromMe: Number(m.sender_id) === uId,
        lastTime: m.created_at,
        unreadCount: unreadRow ? Number(unreadRow.cnt) : 0,
        isTyping: isUserTypingTo(peerId, uId)
      });
    }
  }

  const totalUnread = chats.reduce((sum, c) => sum + c.unreadCount, 0);
  res.json({ chats, totalUnread });
});

app.get('/api/messages/:userId/:peerId', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const uId = Number(req.params.userId);
  const pId = Number(req.params.peerId);
  markUserActive(uId);
  db.run('UPDATE messages SET seen = 1 WHERE sender_id = ? AND receiver_id = ?', [pId, uId]);
  saveDb();
  const msgs = queryAll(
    db,
    'SELECT * FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) ORDER BY created_at ASC',
    [uId, pId, pId, uId]
  );
  res.json({
    messages: msgs,
    partnerTyping: isUserTypingTo(pId, uId),
    partnerOnline: isUserOnline(pId)
  });
});

app.post('/api/messages', async (req, res) => {
  const db = await getDb();
  ensureSchema(db);
  const senderId = Number(req.body.senderId);
  const receiverId = Number(req.body.receiverId);
  const authId = getAuthUserId(req);
  if (authId && authId !== senderId) {
    return res.status(403).json({ error: 'Tidak diizinkan mengirim pesan atas nama orang lain' });
  }

  const conn = queryOne(
    db,
    "SELECT status FROM connections WHERE ((user_a = ? AND user_b = ?) OR (user_a = ? AND user_b = ?)) AND status = 'accepted'",
    [senderId, receiverId, receiverId, senderId]
  );
  if (!conn) {
    return res.status(403).json({ error: 'Harus saling terhubung sebelum mengirim pesan' });
  }

  const cleanText = String(req.body.text || '').trim().slice(0, 300);
  const cleanMedia = req.body.mediaUrl ? String(req.body.mediaUrl) : '';
  const cleanType = ['image', 'video'].includes(req.body.mediaType) ? req.body.mediaType : '';

  if (cleanMedia.length > MAX_MEDIA_CHARS) {
    return res.status(413).json({ error: 'Ukuran media melebihi batas maksimal 2 MB' });
  }
  if (cleanMedia && !cleanMedia.startsWith('data:image/') && !cleanMedia.startsWith('data:video/')) {
    return res.status(400).json({ error: 'Format media tidak valid' });
  }
  if (!cleanText && !cleanMedia) {
    return res.status(400).json({ error: 'Pesan atau media tidak boleh kosong' });
  }

  const now = Date.now();
  typingStatus.delete(`${senderId}_${receiverId}`);
  db.run(
    'INSERT INTO messages (sender_id, receiver_id, text, media_url, media_type, created_at, seen) VALUES (?, ?, ?, ?, ?, ?, 0)',
    [senderId, receiverId, cleanText, cleanMedia, cleanType, now]
  );
  saveDb();
  res.status(201).json({ success: true, created_at: now });
});

/* === ADMIN PANEL === */
app.get('/api/admin/overview', async (req, res) => {
  const db = await getDb();
  const isAdmin = await isAuthorizedAdmin(req, db);
  const users = isAdmin
    ? queryAll(db, "SELECT * FROM users WHERE role = 'user' ORDER BY id DESC").map(u => formatUser(db, u))
    : [];
  const interests = queryAll(db, 'SELECT * FROM interests ORDER BY id ASC');
  const reports = isAdmin ? queryAll(db, 'SELECT * FROM reports ORDER BY id DESC') : [];
  const totalConnections = isAdmin ? db.exec('SELECT COUNT(*) FROM connections')[0].values[0][0] : 0;
  res.json({ users, interests, reports, totalConnections });
});

app.patch('/api/admin/users/:id/status', requireAdmin, async (req, res) => {
  const db = await getDb();
  const userId = Number(req.params.id);
  const user = queryOne(db, 'SELECT status FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

  const nextStatus = user.status === 'active' ? 'suspended' : 'active';
  db.run('UPDATE users SET status = ? WHERE id = ?', [nextStatus, userId]);
  saveDb();
  res.json({ success: true, status: nextStatus });
});

app.post('/api/admin/interests', requireAdmin, async (req, res) => {
  const db = await getDb();
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Nama minat wajib diisi' });
  db.run('INSERT OR IGNORE INTO interests (name) VALUES (?)', [name.trim().slice(0, 24)]);
  saveDb();
  res.status(201).json({ success: true });
});

app.delete('/api/admin/interests/:id', requireAdmin, async (req, res) => {
  const db = await getDb();
  db.run('DELETE FROM interests WHERE id = ?', [Number(req.params.id)]);
  saveDb();
  res.json({ success: true });
});

app.patch('/api/admin/reports/:id/resolve', requireAdmin, async (req, res) => {
  const db = await getDb();
  db.run("UPDATE reports SET status = 'resolved' WHERE id = ?", [Number(req.params.id)]);
  saveDb();
  res.json({ success: true });
});

app.listen(PORT, async () => {
  const db = await getDb();
  ensureSchema(db);
  saveDb();
  console.log(`Server Connected berjalan di http://localhost:${PORT}`);
  console.log(`- Aplikasi User : http://localhost:${PORT}/index.html`);
  console.log(`- Panel Admin   : http://localhost:${PORT}/admin.html`);
});