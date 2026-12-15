const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

// Gunakan DB_PATH dari environment hosting jika tersedia, atau default ke folder lokal
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'connected.db');
let dbInstance = null;

function saveDb() {
  if (!dbInstance) return;
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const data = dbInstance.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

async function getDb() {
  if (dbInstance) return dbInstance;
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    dbInstance = new SQL.Database(buffer);
  } else {
    dbInstance = new SQL.Database();
  }

  dbInstance.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT DEFAULT '123456',
      role TEXT DEFAULT 'user',
      status TEXT DEFAULT 'active',
      age INTEGER,
      gender TEXT,
      city TEXT,
      u TEXT,
      bio TEXT DEFAULT '',
      avatar_url TEXT,
      lat REAL,
      lng REAL,
      location_updated_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS interests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_interests (
      user_id INTEGER NOT NULL,
      interest_name TEXT NOT NULL,
      PRIMARY KEY (user_id, interest_name)
    );

    CREATE TABLE IF NOT EXISTS connections (
      user_a INTEGER NOT NULL,
      user_b INTEGER NOT NULL,
      status TEXT DEFAULT 'accepted',
      created_at INTEGER,
      PRIMARY KEY (user_a, user_b)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL,
      receiver_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      media_url TEXT,
      media_type TEXT,
      seen INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter TEXT NOT NULL,
      target TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT DEFAULT 'open'
    );
  `);

  try { dbInstance.run('ALTER TABLE users ADD COLUMN avatar_url TEXT'); } catch (e) {}
  try { dbInstance.run("ALTER TABLE connections ADD COLUMN status TEXT DEFAULT 'accepted'"); } catch (e) {}
  try { dbInstance.run('ALTER TABLE connections ADD COLUMN created_at INTEGER'); } catch (e) {}
  try { dbInstance.run('ALTER TABLE messages ADD COLUMN media_url TEXT'); } catch (e) {}
  try { dbInstance.run('ALTER TABLE messages ADD COLUMN media_type TEXT'); } catch (e) {}

  try {
    dbInstance.run(
      'UPDATE connections SET created_at = ? WHERE created_at IS NULL OR created_at = 0',
      [Date.now() - 86400000]
    );
  } catch (e) {}
  saveDb();

  const countRes = dbInstance.exec('SELECT COUNT(*) FROM users');
  const count = countRes[0].values[0][0];

  if (count === 0) {
    const defaultInts = [
      'Anime', 'Musik rock', 'Fotografi', 'Ngopi', 'Coding', 'Badminton',
      'Hiking', 'Baca buku', 'Musik', 'Travel', 'Film', 'Olahraga',
      'Kuliner', 'Gaming', 'Seni', 'Kopi'
    ];
    defaultInts.forEach(name => dbInstance.run('INSERT OR IGNORE INTO interests (name) VALUES (?)', [name]));

    const now = Date.now();
    dbInstance.run(
      `INSERT INTO users (name, email, password, role, status, age, gender, city, u, bio)
       VALUES (?, ?, ?, 'admin', 'active', 25, 'Laki-laki', 'Bekasi', 'Connected HQ', 'Admin sistem')`,
      ['Administrator', 'admin@connected.com', 'connected2026']
    );

    const demos = [
      ['Rafi Pratama', 'rafi@campus.ac.id', 'active', 22, 'Laki-laki', 'Bekasi', 'Teknik Informatika', 'Lagi cari teman diskusi project web dan kopi sore.', -6.2360, 106.9770, ['Coding', 'Ngopi', 'Badminton']],
      ['Alya Salsabila', 'alya@campus.ac.id', 'active', 21, 'Perempuan', 'Bekasi', 'Desain Komunikasi Visual', 'Suka hunting foto dan nonton anime akhir pekan.', -6.2420, 106.9790, ['Anime', 'Musik rock', 'Fotografi']],
      ['Dimas Wicaksono', 'dimas@campus.ac.id', 'active', 23, 'Laki-laki', 'Bekasi', 'Sistem Informasi', 'Ayo ngoding bareng, atau cari bakso enak.', -6.2320, 106.9820, ['Coding', 'Hiking', 'Baca buku']],
      ['Nadia Rahma', 'nadia@campus.ac.id', 'active', 22, 'Perempuan', 'Bekasi', 'Psikologi', 'Penikmat kafe tenang dan playlist rock.', -6.2480, 106.9830, ['Ngopi', 'Baca buku', 'Musik rock']],
      ['Fajar Nugroho', 'fajar@campus.ac.id', 'active', 24, 'Laki-laki', 'Bekasi', 'Manajemen', 'Main badminton hampir tiap Kamis malam.', -6.2260, 106.9680, ['Badminton', 'Hiking']],
      ['Salsa Maharani', 'salsa@campus.ac.id', 'suspended', 20, 'Perempuan', 'Bogor', 'Ilmu Komunikasi', 'Di luar jangkauan 2 km.', -6.5971, 106.8060, ['Anime', 'Fotografi']]
    ];

    demos.forEach(([name, email, status, age, gender, city, u, bio, lat, lng, ints]) => {
      dbInstance.run(
        `INSERT INTO users (name, email, role, status, age, gender, city, u, bio, lat, lng, location_updated_at)
         VALUES (?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, email, status, age, gender, city, u, bio, lat, lng, now]
      );
      const id = dbInstance.exec('SELECT last_insert_rowid()')[0].values[0][0];
      ints.forEach(tag => dbInstance.run('INSERT INTO user_interests (user_id, interest_name) VALUES (?, ?)', [id, tag]));
    });

    dbInstance.run(
      'INSERT INTO reports (reporter, target, reason, status) VALUES (?, ?, ?, ?)',
      ['Alya Salsabila', 'Salsa Maharani', 'Lokasi tidak sesuai / di luar jangkauan', 'open']
    );

    saveDb();
  }

  return dbInstance;
}

function queryAll(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function queryOne(db, sql, params = []) {
  const rows = queryAll(db, sql, params);
  return rows[0] || null;
}

module.exports = { getDb, saveDb, queryAll, queryOne };