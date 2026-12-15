/* ============================================================
   CONNECTED — script.js (Terhubung ke SQLite Backend API)
   ============================================================ */

/* ============ DATA ============ */
const ALL = ['Anime', 'Musik rock', 'Fotografi', 'Ngopi', 'Coding', 'Badminton',
    'Hiking', 'Baca buku', 'Musik', 'Travel', 'Film', 'Olahraga',
    'Kuliner', 'Gaming', 'Seni', 'Kopi'];

const MAX_DIST = 2000; // meter (radius 2 km)
const TTL = 30;        // masa berlaku lokasi (menit)

const AVATAR_COLORS = ['#ead9e9', '#f5dfd3', '#e0e7df', '#e9e1d5'];

const me = {
    id: null,
    name: '',
    email: '',
    bio: '',
    age: null,
    gender: '',
    city: '',
    avatarUrl: '',
    ints: new Set(),
    onboarded: false
};

let people = [];

const connectionsState = {
    connected: new Set(),
    outgoing: new Set(),
    incoming: new Set()
};

const notifs = [];
const chats = {};
const unreadByPeer = {};
const typingByPeer = {};

const state = {
    age: null,          // umur sesi lokasi (menit); null = belum aktif
    busy: false,        // sedang memindai
    filter: 'nearest',  // filter halaman pencarian
    typing: {},
    locationEnabled: false,
    obStep: 1,
    obEditing: false,
    obSelected: new Set(),
    obGender: ''
};

let activePersonId = null;
let activeChatId = null;
let statusPollTimer = null;
let chatPollTimer = null;
let lastTypingSentAt = 0;
let pendingAvatarUrl = null;

/* ============ HELPERS ============ */
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const ini = (n) => (n || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const fmtDist = (d) => d < 1000 ? d + ' m' : (d / 1000).toFixed(1).replace('.', ',') + ' km';
const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const getPerson = (id) => people.find(p => Number(p.id) === Number(id));
const hasInt = (x) => [...me.ints].some(m => m.toLowerCase() === x.toLowerCase());
const sharedWith = (p) => (p.i || []).filter(hasInt);
const valid = () => state.age !== null && state.age < TTL;
const isDesktop = () => window.matchMedia('(min-width: 900px)').matches;

const lastKnownDist = {};
function normalizeApiUser(u) {
    const id = Number(u.id);
    if (typeof u.d === 'number' && Number.isFinite(u.d)) {
        lastKnownDist[id] = u.d;
    }
    const existing = typeof getPerson === 'function' ? getPerson(id) : null;
    const resolvedDist = lastKnownDist[id] ?? existing?.d ?? 500;

    return {
        id,
        n: u.name,
        email: u.email,
        u: u.u || u.campus_or_dept || u.city || 'Pengguna Connected',
        age: u.age || null,
        gender: u.gender || '',
        city: u.city || '',
        avatarUrl: u.avatar_url || '',
        d: resolvedDist,
        isNearby: typeof u.d === 'number',
        i: Array.isArray(u.ints) ? u.ints : [],
        b: u.bio || 'Belum mengisi bio.',
        initial: ini(u.name),
        color: AVATAR_COLORS[id % AVATAR_COLORS.length],
        status: u.status || 'active'
    };
}

function avatarInner(url, initial) {
    if (url) {
        return `<img src="${esc(url)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block">`;
    }
    return esc(initial);
}

function setAvatarEl(el, url, initial, bgColor) {
    if (!el) return;
    el.style.overflow = 'hidden';
    if (bgColor) el.style.background = bgColor;
    el.innerHTML = avatarInner(url, initial);
}

function compressAvatarFile(file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type.startsWith('image/')) {
            reject(new Error('Pilih file gambar yang valid'));
            return;
        }
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                const size = 200;
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                const minSide = Math.min(img.width, img.height);
                const sx = (img.width - minSide) / 2;
                const sy = (img.height - minSide) / 2;
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
                resolve(canvas.toDataURL('image/jpeg', 0.78));
            };
            img.onerror = () => reject(new Error('Gagal memproses gambar'));
            img.src = ev.target.result;
        };
        reader.onerror = () => reject(new Error('Gagal membaca file'));
        reader.readAsDataURL(file);
    });
}

function prepareChatMedia(file) {
    return new Promise((resolve, reject) => {
        if (!file) return reject(new Error('File tidak valid'));

        if (file.type.startsWith('image/')) {
            const reader = new FileReader();
            reader.onload = (ev) => {
                const img = new Image();
                img.onload = () => {
                    const maxDim = 640;
                    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
                    const w = Math.round(img.width * scale);
                    const h = Math.round(img.height * scale);
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                    resolve({
                        mediaType: 'image',
                        mediaUrl: canvas.toDataURL('image/jpeg', 0.8)
                    });
                };
                img.onerror = () => reject(new Error('Gagal memproses foto'));
                img.src = ev.target.result;
            };
            reader.onerror = () => reject(new Error('Gagal membaca foto'));
            reader.readAsDataURL(file);
            return;
        }

        if (file.type.startsWith('video/')) {
            if (file.size > 6 * 1024 * 1024) {
                reject(new Error('Ukuran video maksimal 6 MB'));
                return;
            }
            const reader = new FileReader();
            reader.onload = (ev) => resolve({
                mediaType: 'video',
                mediaUrl: ev.target.result
            });
            reader.onerror = () => reject(new Error('Gagal membaca video'));
            reader.readAsDataURL(file);
            return;
        }

        reject(new Error('Format harus berupa foto atau video (MP4/WebM)'));
    });
}

function ago(ts) {
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 10) return 'Baru saja';
    if (s < 60) return s + ' dtk lalu';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' mnt lalu';
    const h = Math.floor(m / 60);
    if (h < 24) return h + ' jam lalu';
    return Math.floor(h / 24) + ' hari lalu';
}
const hm = (ts) => new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove('show'), 2400);
}

function togglePassword(inputId, btn) {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    const isHidden = inp.type === 'password';
    inp.type = isHidden ? 'text' : 'password';
    btn.innerHTML = `<i data-lucide="${isHidden ? 'eye-off' : 'eye'}" style="width:18px;height:18px"></i>`;
    if (window.lucide) lucide.createIcons();
}

function updateBadge(key, n) {
    $$(`.nav-badge[data-badge="${key}"]`).forEach(b => {
        b.textContent = n;
        b.classList.toggle('on', n > 0);
    });
}

function refreshBadges() {
    updateBadge('notif', notifs.filter(n => n.unread).length);
    const totalUnreadMsgs = Object.values(unreadByPeer).reduce((sum, n) => sum + (Number(n) || 0), 0);
    updateBadge('messages', totalUnreadMsgs);
}

/* ============ SINKRONISASI DATA DARI SERVER ============ */
function applyLocationTimestamp(ts) {
    const locTs = Number(ts);
    if (!locTs || Number.isNaN(locTs)) {
        state.age = null;
        state.locationEnabled = false;
        return;
    }
    const elapsedMin = Math.max(0, Math.floor((Date.now() - locTs) / 60000));
    state.age = elapsedMin;
    state.locationEnabled = elapsedMin < TTL;
}

async function syncPeopleFromServer() {
    if (!me.id) return;
    try {
        const res = await fetch(`/api/discover/${me.id}?all=1`);
        if (!res.ok) return;
        const data = await res.json();

        if ('location_updated_at' in data) {
            applyLocationTimestamp(data.location_updated_at);
            try {
                const raw = localStorage.getItem('connected_session');
                if (raw) {
                    const parsed = JSON.parse(raw);
                    parsed.location_updated_at = data.location_updated_at;
                    localStorage.setItem('connected_session', JSON.stringify(parsed));
                }
            } catch (e) { }
        }

        if (Array.isArray(data.people)) {
            const nearbyMap = new Map(data.people.map(u => [Number(u.id), { ...normalizeApiUser(u), isNearby: true }]));
            people = people
                .filter(p => !nearbyMap.has(p.id))
                .map(p => ({ ...p, isNearby: false }));
            people.push(...nearbyMap.values());
        }
    } catch (e) { }
}

async function syncConnectionsFromServer() {
    if (!me.id) return;
    try {
        const res = await fetch(`/api/connections/${me.id}`);
        if (!res.ok) return;
        const data = await res.json();

        connectionsState.connected = new Set((data.connections || []).map(c => Number(c.id)));
        connectionsState.outgoing = new Set((data.outgoing || []).map(c => Number(c.id)));
        connectionsState.incoming = new Set((data.incoming || []).map(c => Number(c.id)));

        [...(data.connections || []), ...(data.outgoing || []), ...(data.incoming || [])].forEach(raw => {
            const norm = normalizeApiUser(raw);
            const idx = people.findIndex(p => p.id === norm.id);
            if (idx >= 0) {
                const keepNearby = people[idx].isNearby;
                people[idx] = { ...people[idx], ...norm, isNearby: keepNearby };
            } else {
                people.push({ ...norm, isNearby: false });
            }
        });
    } catch (e) { }
}

async function syncInterestsListFromServer() {
    try {
        const res = await fetch('/api/admin/overview');
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.interests)) {
            data.interests.forEach(item => {
                if (item.name && !ALL.some(a => a.toLowerCase() === item.name.toLowerCase())) {
                    ALL.push(item.name);
                }
            });
        }
    } catch (e) { }
}

/* ============ ROUTER ============ */
const APP_SCREENS = ['discover', 'messages', 'chat', 'notifications', 'profile',
    'person', 'connections', 'location', 'expired', 'search'];
const NAV_SCREENS = ['discover', 'messages', 'notifications', 'profile'];
const AUTH_SCREENS = ['login', 'register', 'onboarding'];
const INBOX_SCREENS = ['messages', 'chat'];

let currentScreen = 'login';
let prevScreen = 'discover';

function showScreen(name) {
    if (APP_SCREENS.includes(name) && !me.onboarded) {
        showScreen('onboarding');
        return;
    }

    const target = document.getElementById('screen-' + name);
    if (!target) return;

    if (name !== currentScreen) {
        prevScreen = currentScreen;
        currentScreen = name;
    }

    document.body.classList.toggle('auth-mode', AUTH_SCREENS.includes(name));
    document.body.classList.toggle('inbox-mode', INBOX_SCREENS.includes(name));

    $$('.screen').forEach(s => s.classList.remove('active'));
    target.classList.add('active');

    const navKey = name === 'chat' ? 'messages' : name;
    $$('.nav-item, .side-item').forEach(b => {
        b.classList.toggle('active', b.dataset.screen === navKey);
    });

    const bottomNav = $('#bottomNav');
    if (bottomNav) bottomNav.style.display = NAV_SCREENS.includes(name) ? 'flex' : 'none';

    if (name === 'discover') renderDiscover();
    if (name === 'connections') renderConnections();
    if (name === 'notifications') renderNotifs();
    if (name === 'profile') renderProfile();
    if (name === 'search') renderSearch();

    if (INBOX_SCREENS.includes(name)) {
        if (name === 'messages') activeChatId = null;
        renderChats();
        $('#screen-chat').classList.toggle('empty', !activeChatId);
        if (activeChatId) renderMessages();
    }

    const app = $('.app-content');
    if (app) app.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function goBack() {
    let dest = prevScreen;
    if (dest === currentScreen || ['login', 'register', 'onboarding', 'person'].includes(dest)) {
        dest = 'discover';
    }
    showScreen(dest);
}

/* ============================================================
   ONBOARDING
   ============================================================ */
function openOnboarding(editing = false) {
    state.obEditing = editing;
    state.obStep = 1;
    state.obSelected = new Set(me.ints);
    state.obGender = me.gender || '';

    $('#obName').value = me.name || '';
    $('#obAge').value = me.age || '';
    $('#obCity').value = me.city || '';
    $('#obBio').value = me.bio || '';

    $$('#obGender .chip-btn').forEach(b => {
        b.setAttribute('aria-pressed', b.dataset.val === state.obGender ? 'true' : 'false');
        b.onclick = () => {
            state.obGender = b.dataset.val;
            $$('#obGender .chip-btn').forEach(x =>
                x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
        };
    });

    renderObInts();
    updateObProgress();
    showScreen('onboarding');
}

function obExit() {
    if (state.obEditing) showScreen('profile');
    else showScreen('register');
}

function renderObInts() {
    const box = $('#obInts');
    box.innerHTML = ALL.map((m, k) =>
        `<button type="button" class="chip-btn" aria-pressed="${state.obSelected.has(m)}" data-k="${k}">${esc(m)}</button>`
    ).join('');

    $$('#obInts [data-k]').forEach(b => b.onclick = () => {
        const m = ALL[b.dataset.k];
        state.obSelected.has(m) ? state.obSelected.delete(m) : state.obSelected.add(m);
        renderObInts();
    });
    updateObIntCount();
}

function updateObIntCount() {
    const n = state.obSelected.size;
    const el = $('#obIntCount');
    el.textContent = `${n} minat dipilih · butuh min. 3`;
    el.style.color = n >= 3 ? '#5b9d78' : '#938b98';
    $('#obIntNext').disabled = n < 3;
}

function obAddCustomInt() {
    const inp = $('#obNewInt');
    const v = inp.value.trim().replace(/\s+/g, ' ').slice(0, 24);
    if (!v) return;
    const ex = ALL.find(a => a.toLowerCase() === v.toLowerCase());
    if (ex) {
        state.obSelected.add(ex);
    } else {
        ALL.push(v);
        state.obSelected.add(v);
    }
    inp.value = '';
    renderObInts();
    toast(`Minat "${v}" ditambahkan`);
}

function updateObProgress() {
    $('#obProgress').style.width = (state.obStep / 3 * 100) + '%';
    $('#obStepLabel').textContent = `Langkah ${state.obStep} dari 3`;
    $$('.ob-step').forEach(s => {
        s.classList.toggle('active', Number(s.dataset.step) === state.obStep);
    });
}

function obValidateStep1() {
    const name = $('#obName').value.trim();
    if (!name) { toast('Nama wajib diisi'); return false; }

    const rawAge = $('#obAge').value.trim();
    const age = rawAge ? Number(rawAge) : null;
    if (age !== null && (!Number.isFinite(age) || age < 13 || age > 100)) {
        toast('Umur harus antara 13 dan 100');
        return false;
    }

    me.name = name;
    me.age = age;
    me.gender = state.obGender;
    me.city = $('#obCity').value.trim();
    me.bio = $('#obBio').value.trim();
    return true;
}

function obNext() {
    if (state.obStep === 1 && !obValidateStep1()) return;
    if (state.obStep === 2) {
        if (state.obSelected.size < 3) {
            toast('Pilih minimal 3 minat dulu');
            return;
        }
        me.ints = new Set(state.obSelected);
    }
    if (state.obStep < 3) {
        state.obStep++;
        updateObProgress();
        if (state.obStep === 3) renderObSummary();
    }
}

function obBack() {
    if (state.obStep > 1) {
        state.obStep--;
        updateObProgress();
    }
}

function renderObSummary() {
    setAvatarEl($('#obSummaryAvatar'), me.avatarUrl, ini(me.name));
    $('#obSumName').textContent = me.name || '—';
    $('#obSumAge').textContent = me.age ? `${me.age} tahun` : '—';
    $('#obSumGender').textContent = me.gender || '—';
    $('#obSumCity').textContent = me.city || '—';
    $('#obSumBio').textContent = me.bio || '—';
    $('#obSumInts').textContent = [...me.ints].join(', ') || '—';
}

async function obFinish() {
    me.onboarded = true;
    await saveProfileToStorage();
    syncMeToUI();
    if (state.obEditing) {
        toast('Profil diperbarui');
        showScreen('profile');
    } else {
        toast('Selamat datang, ' + me.name.split(' ')[0] + '!');
        showScreen('discover');
    }
}

async function obSkip() {
    if (state.obEditing) { showScreen('profile'); return; }
    if (!me.name) me.name = 'Pengguna';
    if (me.ints.size === 0) me.ints = new Set(['Ngopi', 'Coding']);
    me.onboarded = true;
    await saveProfileToStorage();
    syncMeToUI();
    toast('Onboarding dilewati. Kamu bisa lengkapi di Profil.');
    showScreen('discover');
}

/* ============ PROFIL: SIMPAN / MUAT KE SQLITE ============ */
function syncMeToUI() {
    renderProfile();
    renderSideUser();
}

function renderSideUser() {
    const name = me.name || 'Pengguna';
    setAvatarEl($('#sideAvatar'), me.avatarUrl, ini(name));
    $('#sideName').textContent = name;
    $('#sideEmail').textContent = me.email || '';
}

async function saveProfileToStorage() {
    if (!me.id) return;
    try {
        const res = await fetch(`/api/users/${me.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: me.name,
                age: me.age,
                gender: me.gender,
                city: me.city,
                bio: me.bio,
                avatar_url: me.avatarUrl,
                ints: [...me.ints]
            })
        });
        const data = await res.json();
        if (res.ok && data.user) {
            localStorage.setItem('connected_session', JSON.stringify({
                ...data.user,
                avatar_url: me.avatarUrl,
                onboarded: me.onboarded
            }));
        }
    } catch (e) {
        console.error('Gagal menyimpan profil ke server:', e);
    }
}

function loadProfileFromStorage() {
    try {
        const raw = localStorage.getItem('connected_session');
        if (!raw) return;
        const d = JSON.parse(raw);
        me.id = d.id || null;
        me.name = d.name || '';
        me.email = d.email || '';
        me.age = d.age || null;
        me.gender = d.gender || '';
        me.city = d.city || '';
        me.bio = d.bio || '';
        me.avatarUrl = d.avatar_url || d.avatarUrl || '';
        me.ints = new Set(d.ints || []);
        me.onboarded = !!d.onboarded;
        if (d.location_updated_at) {
            applyLocationTimestamp(d.location_updated_at);
        }
        me.ints.forEach(m => {
            if (!ALL.some(a => a.toLowerCase() === m.toLowerCase())) ALL.push(m);
        });
    } catch (e) { }
}

function logout() {
    try { localStorage.removeItem('connected_session'); } catch (e) { }

    me.id = null;
    me.onboarded = false;
    me.name = '';
    me.email = '';
    me.bio = '';
    me.age = null;
    me.gender = '';
    me.city = '';
    me.avatarUrl = '';
    me.ints = new Set();
    state.age = null;
    state.locationEnabled = false;
    activeChatId = null;
    activePersonId = null;
    people = [];
    notifs.length = 0;
    Object.keys(unreadByPeer).forEach(k => delete unreadByPeer[k]);
    Object.keys(typingByPeer).forEach(k => delete typingByPeer[k]);
    connectionsState.connected.clear();
    connectionsState.outgoing.clear();
    connectionsState.incoming.clear();

    syncMeToUI();
    showScreen('login');
    toast('Kamu telah keluar');
}

/* ============================================================
   LOKASI & RADAR (REAL GPS GEOLOCATION)
   ============================================================ */
function renderLocationBanner() {
    const banner = $('.location-banner');
    const label = $('#locationLabel');
    if (!banner || !label) return;

    const none = state.age === null;
    const expired = !none && state.age >= TTL;
    const left = Math.max(0, TTL - (state.age || 0));

    banner.classList.toggle('expired', none || expired);

    if (none) label.textContent = 'Aktifkan GPS untuk menemukan teman di radius 2 km';
    else if (expired) label.textContent = `Lokasi kedaluwarsa (${state.age} mnt lalu)`;
    else label.textContent = `GPS Aktif · berlaku ${left} mnt lagi`;

    let bar = banner.querySelector('.loc-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'loc-bar';
        bar.innerHTML = '<span></span>';
        banner.querySelector('div').appendChild(bar);
    }
    bar.querySelector('span').style.width = (none || expired) ? '0%' : (left / TTL * 100) + '%';
}

function getRealGpsPosition() {
    return new Promise((resolve, reject) => {
        if (!('geolocation' in navigator)) {
            reject(new Error('Browser tidak mendukung GPS'));
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy: Math.round(pos.coords.accuracy)
            }),
            (err) => {
                if (err.code === 1) reject(new Error('Izin akses lokasi ditolak. Aktifkan izin lokasi di browser.'));
                else if (err.code === 2) reject(new Error('Sinyal GPS tidak tersedia. Pastikan GPS perangkat aktif.'));
                else if (err.code === 3) reject(new Error('Waktu pencarian sinyal GPS habis. Coba lagi.'));
                else reject(new Error('Gagal mendapatkan lokasi GPS.'));
            },
            {
                enableHighAccuracy: true,
                timeout: 12000,
                maximumAge: 0
            }
        );
    });
}

async function pushLocationToServer(lat, lng) {
    if (!me.id) return false;
    const res = await fetch(`/api/users/${me.id}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lng })
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (data.location_updated_at) {
        applyLocationTimestamp(data.location_updated_at);
        try {
            const raw = localStorage.getItem('connected_session');
            if (raw) {
                const parsed = JSON.parse(raw);
                parsed.location_updated_at = data.location_updated_at;
                localStorage.setItem('connected_session', JSON.stringify(parsed));
            }
        } catch (e) { }
    }
    await syncPeopleFromServer();
    return true;
}

async function search() {
    if (state.busy) return;
    state.busy = true;

    const BL = [[31, 30], [68, 34], [38, 70], [72, 68], [55, 22]];
    const STEPS = ['Mengambil titik satelit GPS perangkat', 'Menghitung jarak Haversine radius 2 km', 'Mencocokkan minat'];

    $('#scanArea').innerHTML = `
    <div class="scan-card">
      <b style="font-size:12px">Memindai area sekitarmu…</b>
      <div class="muted" style="font-size:9px;margin-bottom:6px">Radius 2 km dari posisi GPS asli</div>
      <div class="radar">
        <div class="sweep"></div>
        <span class="core"></span>
        ${BL.map(p => `<span class="blip" style="left:${p[0]}%;top:${p[1]}%"></span>`).join('')}
      </div>
      ${STEPS.map(s => `<div class="scan-step"><span class="d">✓</span>${s}</div>`).join('')}
    </div>`;

    $$('.scan-step').forEach((r, i) => setTimeout(() => r.classList.add('on'), 400 + i * 500));
    $$('.blip').forEach((b, i) => setTimeout(() => b.classList.add('on'), 700 + i * 400));

    try {
        const coords = await getRealGpsPosition();
        await pushLocationToServer(coords.lat, coords.lng);

        state.busy = false;
        state.age = 0;
        state.locationEnabled = true;
        $('#scanArea').innerHTML = '';
        toast(`Lokasi GPS diperbarui (±${coords.accuracy} m)`);
        if (currentScreen === 'discover') renderDiscover();
    } catch (err) {
        state.busy = false;
        $('#scanArea').innerHTML = '';
        toast(err.message);
        if (currentScreen === 'discover') renderDiscover();
    }
}

async function activateLocation() {
    try {
        toast('Mencari titik GPS...');
        const coords = await getRealGpsPosition();
        await pushLocationToServer(coords.lat, coords.lng);
        state.locationEnabled = true;
        state.age = 0;
        toast(`GPS aktif · ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`);
        showScreen('discover');
    } catch (err) {
        toast(err.message);
    }
}

/* ============================================================
   DISCOVER
   ============================================================ */
function personCard(p) {
    const sh = sharedWith(p);
    const isConnected = connectionsState.connected.has(p.id);
    const isPending = connectionsState.outgoing.has(p.id);
    const isIncoming = connectionsState.incoming.has(p.id);
    const badge = isConnected ? '✓' : (isPending ? '⏳' : (isIncoming ? '♡' : ''));
    const why = sh.length ? `Sama suka ${sh.slice(0, 2).join(', ')}` : '';
    return `<article class="person-card" onclick="openPerson(${p.id})">
    <div class="avatar" style="background:${p.color};overflow:hidden">${avatarInner(p.avatarUrl, p.initial)}</div>
    <b>${esc(p.n)}</b>
    <small>${esc(p.u)}</small>
    <div class="distance">⌖ ${fmtDist(p.d)} <span class="why">${badge || esc(why)}</span></div>
  </article>`;
}

function suggestion(p) {
    const isConnected = connectionsState.connected.has(p.id);
    const isPending = connectionsState.outgoing.has(p.id);
    const isIncoming = connectionsState.incoming.has(p.id);

    let btn = `<button class="round-action" onclick="connect(${p.id}, event)" title="Hubungkan">＋</button>`;
    if (isConnected) {
        btn = `<button class="round-action" disabled title="Terhubung">✓</button>`;
    } else if (isPending) {
        btn = `<button class="round-action" disabled title="Menunggu konfirmasi">⏳</button>`;
    } else if (isIncoming) {
        btn = `<button class="round-action" onclick="respondConnect(${p.id}, 'accept', event)" title="Terima permintaan">✓</button>`;
    }

    return `<div class="suggestion">
    <div class="avatar" style="background:${p.color};overflow:hidden">${avatarInner(p.avatarUrl, p.initial)}</div>
    <div class="suggestion-info" onclick="openPerson(${p.id})" style="cursor:pointer">
      <b>${esc(p.n)}</b>
      <small>${p.i.slice(0, 2).map(esc).join(' · ')} · ${fmtDist(p.d)}</small>
    </div>
    ${btn}
  </div>`;
}

function renderDiscover() {
    renderLocationBanner();
    if (!state.busy) $('#scanArea').innerHTML = '';

    const grid = $('#peopleGrid');
    const sug = $('#suggestionList');

    if (!valid()) {
        const expired = state.age !== null;
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
      <b>${expired ? 'Lokasi kedaluwarsa' : 'Lokasi belum aktif'}</b>
      ${expired ? 'Perbarui lokasi untuk melihat orang di sekitarmu.' : 'Tekan tombol di bawah untuk mulai mencari teman.'}
      <div style="margin-top:12px">
        <button class="primary-button" onclick="${expired ? "showScreen('expired')" : 'search()'}" style="width:auto;padding:0 20px">${expired ? '⌖ Perbarui lokasi' : '⌖ Cari Teman'}</button>
      </div>
    </div>`;
        sug.innerHTML = '';
        return;
    }

    const inRadius = people.filter(p => p.isNearby && p.d <= MAX_DIST)
        .sort((a, b) => sharedWith(b).length - sharedWith(a).length || a.d - b.d);

    grid.innerHTML = inRadius.length
        ? inRadius.slice(0, 4).map(personCard).join('')
        : `<div class="empty-state" style="grid-column:1/-1"><b>Belum ada orang</b>Coba lagi nanti.</div>`;

    sug.innerHTML = inRadius.slice(0, 3).map(suggestion).join('') || '<p class="muted">Belum ada saran.</p>';
}

/* ============================================================
   PENCARIAN
   ============================================================ */
function renderSearch() {
    const box = $('#searchPeople');

    if (!valid()) {
        box.innerHTML = `<div class="empty-state"><b>Lokasi belum aktif</b>Aktifkan lokasi dulu untuk mencari teman di sekitarmu.
      <div style="margin-top:12px"><button class="primary-button" onclick="showScreen('location')" style="width:auto;padding:0 20px">⌖ Atur lokasi</button></div></div>`;
        return;
    }

    const q = ($('#peopleFilter').value || '').trim().toLowerCase();
    let list = people.filter(p => p.isNearby && (state.filter === 'all' || p.d <= MAX_DIST));

    if (state.filter === 'shared') list = list.filter(p => sharedWith(p).length > 0);

    if (q) {
        list = list.filter(p =>
            p.n.toLowerCase().includes(q) ||
            p.u.toLowerCase().includes(q) ||
            p.i.some(x => x.toLowerCase().includes(q)));
    }

    list.sort((a, b) => state.filter === 'shared'
        ? sharedWith(b).length - sharedWith(a).length || a.d - b.d
        : a.d - b.d);

    box.innerHTML = list.length
        ? list.map(suggestion).join('')
        : `<div class="empty-state"><b>Tidak ada hasil</b>Coba kata kunci atau filter lain.</div>`;
}

/* ============================================================
   NOTIFIKASI (KHUSUS KONEKSI — RIWAYAT TETAP TAMPIL, STATUS TERBACA)
   ============================================================ */
const seenNotifIds = new Set(JSON.parse(localStorage.getItem('connected_seen_notifs') || '[]'));

function saveSeenNotifs() {
    try {
        localStorage.setItem('connected_seen_notifs', JSON.stringify([...seenNotifIds]));
    } catch (e) { }
}

function addConnectNotif(pId) {
    const id = `local_conn_${pId}`;
    if (notifs.some(n => n.id === id)) return false;
    notifs.unshift({
        id,
        pId,
        ts: Date.now(),
        unread: !seenNotifIds.has(id),
        type: 'connect'
    });
    refreshBadges();
    return true;
}

async function syncNotifsFromServer() {
    if (!me.id) return;
    try {
        const res = await fetch(`/api/notifications/${me.id}`);
        if (!res.ok) return;
        const data = await res.json();
        if (!Array.isArray(data.notifications)) return;

        let hasNewUnread = false;
        const validIds = new Set();

        data.notifications.forEach(item => {
            if (!['connect', 'connect_request'].includes(item.type)) return;
            validIds.add(item.id);

            if (item.peer) {
                const norm = normalizeApiUser(item.peer);
                const idx = people.findIndex(p => p.id === norm.id);
                if (idx >= 0) {
                    const keepNearby = people[idx].isNearby;
                    people[idx] = { ...people[idx], ...norm, isNearby: keepNearby };
                } else {
                    people.push({ ...norm, isNearby: false });
                }
            }

            const isOldAccepted = item.type === 'connect' && item.ts && (Date.now() - Number(item.ts) > 5 * 60 * 1000);
            if (isOldAccepted) seenNotifIds.add(item.id);

            const isUnread = item.type === 'connect_request' ? true : !seenNotifIds.has(item.id);
            const existing = notifs.find(n => n.id === item.id);

            if (!existing) {
                notifs.push({
                    id: item.id,
                    pId: Number(item.pId),
                    ts: Number(item.ts) || Date.now(),
                    unread: isUnread,
                    type: item.type
                });
                if (isUnread) hasNewUnread = true;
            } else {
                existing.ts = Number(item.ts) || existing.ts;
                existing.unread = isUnread;
                existing.type = item.type;
            }
        });

        saveSeenNotifs();

        for (let i = notifs.length - 1; i >= 0; i--) {
            if (!notifs[i].id.startsWith('local_') && !validIds.has(notifs[i].id)) {
                notifs.splice(i, 1);
            }
        }

        refreshBadges();
        if (currentScreen === 'notifications') renderNotifs();
        if (hasNewUnread && currentScreen !== 'notifications') {
            const latest = notifs.find(n => n.unread);
            const p = latest ? getPerson(latest.pId) : null;
            if (p) {
                toast(latest.type === 'connect_request'
                    ? `${p.n} ingin terhubung denganmu`
                    : `${p.n} terhubung denganmu`);
            }
        }
    } catch (e) { }
}

function renderNotifs() {
    const list = $('#notifList');
    const items = notifs
        .filter(n => ['connect', 'connect_request'].includes(n.type))
        .sort((a, b) => (b.ts - a.ts) || (b.pId - a.pId));

    if (!items.length) {
        list.innerHTML = `<div class="empty-state"><b>Belum ada notifikasi</b>Permintaan Connect baru akan muncul di sini.</div>`;
        refreshBadges();
        return;
    }

    list.innerHTML = items.map(n => {
        const p = getPerson(n.pId);
        if (!p) return '';
        const isReq = n.type === 'connect_request';
        return `<div class="notice-card ${n.unread ? 'unread' : ''}" onclick="openPerson(${p.id})">
      <div class="avatar avatar-small" style="background:${p.color};overflow:hidden;flex-shrink:0">${avatarInner(p.avatarUrl, p.initial)}</div>
      <div style="flex:1">
        <b>${esc(p.n)}</b>
        <p>${isReq ? 'ingin terhubung denganmu' : 'terhubung denganmu'}</p>
        <small>${ago(n.ts)} · ${esc(p.u)}</small>
        ${isReq ? `
          <div style="display:flex;align-items:center;gap:8px;margin-top:10px">
            <button type="button" class="primary-button" style="height:34px;font-size:12px;padding:0 16px;width:auto;margin:0;display:inline-flex;align-items:center;justify-content:center;gap:4px" onclick="respondConnect(${p.id}, 'accept', event)">✓ Terima</button>
            <button type="button" class="secondary-button" style="height:34px;font-size:12px;padding:0 16px;width:auto;margin:0;display:inline-flex;align-items:center;justify-content:center;gap:4px" onclick="respondConnect(${p.id}, 'decline', event)">✕ Tolak</button>
          </div>
        ` : ''}
      </div>
    </div>`;
    }).join('');

    refreshBadges();

    const readables = items.filter(n => n.unread && n.type === 'connect');
    if (readables.length) {
        clearTimeout(renderNotifs._t);
        renderNotifs._t = setTimeout(() => {
            readables.forEach(n => {
                n.unread = false;
                seenNotifIds.add(n.id);
            });
            saveSeenNotifs();
            refreshBadges();
        }, 1500);
    }
}

/* ============================================================
   CHAT REAL-TIME, UNREAD BADGE & TYPING INDICATOR
   ============================================================ */
function connectionsList() {
    const ids = new Set([
        ...connectionsState.connected,
        ...Object.keys(chats).map(Number),
        ...Object.keys(unreadByPeer).map(Number)
    ]);
    return [...ids]
        .map(id => getPerson(id))
        .filter(Boolean)
        .map(p => ({ p }));
}

function unreadCountFor(id) {
    return Number(unreadByPeer[id] || 0);
}

function lastTs(id) {
    const ms = chats[id] || [];
    return ms.length ? ms[ms.length - 1].ts : 0;
}

function updateChatHeaderStatus(isTyping, isOnline = false) {
    const statusEl = $('#screen-chat .chat-header small');
    if (!statusEl) return;
    if (isTyping) {
        statusEl.textContent = '● sedang mengetik...';
        statusEl.className = '';
        statusEl.style.color = '#7A5C8E';
        statusEl.style.fontWeight = '600';
    } else if (isOnline) {
        statusEl.textContent = '● Aktif sekarang';
        statusEl.className = 'online';
        statusEl.style.color = '';
        statusEl.style.fontWeight = '';
    } else {
        statusEl.textContent = '';
        statusEl.className = '';
        statusEl.style.color = '';
        statusEl.style.fontWeight = '';
    }
}

async function fetchMessagesFromServer(id, shouldScroll = false) {
    if (!me.id || !id) return;
    try {
        const res = await fetch(`/api/messages/${me.id}/${id}`);
        const data = await res.json();
        if (res.ok && Array.isArray(data.messages)) {
            const prevLen = (chats[id] || []).length;
            const prevTyping = !!state.typing[id];
            state.online = state.online || {};

            unreadByPeer[id] = 0;
            state.typing[id] = !!data.partnerTyping;
            state.online[id] = !!data.partnerOnline;
            updateChatHeaderStatus(state.typing[id], state.online[id]);

            chats[id] = data.messages.map(m => ({
                text: m.text || '',
                mediaUrl: m.media_url || '',
                mediaType: m.media_type || '',
                mine: Number(m.sender_id) === Number(me.id),
                ts: m.created_at,
                status: m.seen ? 'read' : 'sent',
                seen: true
            }));

            refreshBadges();
            if (shouldScroll || chats[id].length !== prevLen || state.typing[id] !== prevTyping) {
                renderMessages();
            }
        }
    } catch (e) { }
}

async function sendTypingSignal(isTyping) {
    if (!me.id || !activeChatId) return;
    try {
        await fetch('/api/typing', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                senderId: me.id,
                receiverId: activeChatId,
                isTyping
            })
        });
    } catch (e) { }
}

async function syncChatsListFromServer() {
    if (!me.id) return;
    try {
        const res = await fetch(`/api/chats/${me.id}`);
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.chats)) {
            Object.keys(unreadByPeer).forEach(k => delete unreadByPeer[k]);
            Object.keys(typingByPeer).forEach(k => delete typingByPeer[k]);

            data.chats.forEach(c => {
                const norm = normalizeApiUser(c.partner);
                const idx = people.findIndex(p => p.id === norm.id);
                if (idx >= 0) {
                    const keepNearby = people[idx].isNearby;
                    people[idx] = { ...people[idx], ...norm, isNearby: keepNearby };
                } else {
                    people.push({ ...norm, isNearby: false });
                }

                unreadByPeer[norm.id] = Number(c.unreadCount || 0);
                typingByPeer[norm.id] = !!c.isTyping;

                if (!chats[norm.id] || chats[norm.id].length === 0) {
                    chats[norm.id] = [{
                        text: c.lastMessage,
                        mine: !!c.lastFromMe,
                        ts: c.lastTime,
                        seen: Number(c.unreadCount || 0) === 0
                    }];
                } else {
                    const lastLocal = chats[norm.id][chats[norm.id].length - 1];
                    if (c.lastTime > lastLocal.ts) {
                        chats[norm.id].push({
                            text: c.lastMessage,
                            mine: !!c.lastFromMe,
                            ts: c.lastTime,
                            seen: Number(c.unreadCount || 0) === 0
                        });
                    }
                }
            });
            refreshBadges();
        }
    } catch (e) { }
}

async function renderChats(skipFetch = false) {
    if (!skipFetch) await syncChatsListFromServer();
    const q = ($('#chatFilter').value || '').trim().toLowerCase();
    const conns = connectionsList()
        .filter(c => !q || c.p.n.toLowerCase().includes(q))
        .sort((a, b) => {
            const uDiff = unreadCountFor(b.p.id) - unreadCountFor(a.p.id);
            if (uDiff !== 0) return uDiff;
            return lastTs(b.p.id) - lastTs(a.p.id);
        });

    const rows = conns.map(c => {
        const ms = chats[c.p.id] || [];
        const last = ms[ms.length - 1];
        const unread = unreadCountFor(c.p.id);
        const isTyping = !!typingByPeer[c.p.id];
        const preview = isTyping
            ? 'sedang mengetik...'
            : (last ? (last.mine ? 'Kamu: ' : '') + last.text : 'Mulai percakapan');
        const time = last ? hm(last.ts) : '';
        const isActive = isDesktop() && activeChatId === c.p.id;
        return `<div class="chat-row${isActive ? ' active' : ''}" onclick="openChat(${c.p.id})">
      <div class="avatar" style="background:${c.p.color};overflow:hidden">${avatarInner(c.p.avatarUrl, c.p.initial)}</div>
      <div class="suggestion-info">
        <b>${esc(c.p.n)}</b>
        <small style="${isTyping ? 'color:#7A5C8E;font-weight:600;' : (unread ? 'color:#1F1B24;font-weight:600;' : '')}">${esc(preview.slice(0, 42))}</small>
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
        <time style="${unread ? 'color:#7A5C8E;font-weight:700;' : ''}">${time}</time>
        ${unread ? `<span class="chat-unread">${unread}</span>` : ''}
      </div>
    </div>`;
    });

    $('#chatList').innerHTML = rows.length
        ? rows.join('')
        : `<div class="empty-state"><b>${q ? 'Tidak ditemukan' : 'Belum ada percakapan'}</b>${q ? 'Coba nama lain.' : 'Klik profil teman lalu pilih Kirim pesan.'}</div>`;

    refreshBadges();
}

async function openChat(id) {
    const p = getPerson(id);
    if (!p) return;
    activeChatId = id;
    unreadByPeer[id] = 0;
    $('#chatName').textContent = p.n;
    setAvatarEl($('#chatAvatar'), p.avatarUrl, p.initial, p.color);
    updateChatHeaderStatus(!!typingByPeer[id], !!state.online?.[id]);
    showScreen('chat');

    await fetchMessagesFromServer(id, true);
    await renderChats(true);
    refreshBadges();
}

function openChatProfile() {
    if (activeChatId) openPerson(activeChatId);
}

function openMediaPreview(src) {
    let modal = document.getElementById('mediaLightbox');
    if (!modal) {
        document.body.insertAdjacentHTML('beforeend', `
            <div id="mediaLightbox" style="position:fixed;inset:0;background:rgba(15,12,20,0.92);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;touch-action:none;transition:background 0.2s ease">
                <button type="button" id="mediaLightboxClose" aria-label="Tutup" style="position:absolute;top:18px;right:18px;width:38px;height:38px;border-radius:50%;border:none;background:rgba(255,255,255,0.16);color:#fff;font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center">✕</button>
                <img id="mediaLightboxImg" src="" alt="Preview" style="max-width:92vw;max-height:86vh;border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,0.45);object-fit:contain;transition:transform 0.2s ease,opacity 0.2s ease;user-select:none">
            </div>
        `);
        modal = document.getElementById('mediaLightbox');
        const img = document.getElementById('mediaLightboxImg');
        const closeBtn = document.getElementById('mediaLightboxClose');

        const closeModal = () => {
            modal.style.display = 'none';
            img.style.transform = '';
            img.style.opacity = '1';
            modal.style.background = 'rgba(15,12,20,0.92)';
        };

        closeBtn.onclick = closeModal;
        modal.onclick = (e) => {
            if (e.target === modal) closeModal();
        };

        let startY = 0;
        let currentY = 0;
        let dragging = false;

        modal.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            startY = e.touches[0].clientY;
            currentY = 0;
            dragging = true;
            img.style.transition = 'none';
        }, { passive: true });

        modal.addEventListener('touchmove', (e) => {
            if (!dragging) return;
            currentY = e.touches[0].clientY - startY;
            if (currentY > 0) {
                img.style.transform = `translateY(${currentY}px) scale(${Math.max(0.85, 1 - currentY / 1000)})`;
                img.style.opacity = String(Math.max(0.4, 1 - currentY / 450));
                modal.style.background = `rgba(15,12,20,${Math.max(0.3, 0.92 - currentY / 450)})`;
            }
        }, { passive: true });

        modal.addEventListener('touchend', () => {
            if (!dragging) return;
            dragging = false;
            img.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
            if (currentY > 90) {
                closeModal();
            } else {
                img.style.transform = '';
                img.style.opacity = '1';
                modal.style.background = 'rgba(15,12,20,0.92)';
            }
        });
    }

    const img = document.getElementById('mediaLightboxImg');
    img.src = src;
    img.style.transform = '';
    img.style.opacity = '1';
    modal.style.background = 'rgba(15,12,20,0.92)';
    modal.style.display = 'flex';
}

function formatChatDate(ts) {
    const d = new Date(ts);
    const now = new Date();
    const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);

    if (diffDays === 0) return 'Hari ini';
    if (diffDays === 1) return 'Kemarin';
    return d.toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'short',
        year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric'
    });
}

function renderMessages() {
    const id = activeChatId;
    if (!id) return;
    const ms = chats[id] || [];

    let lastDateKey = '';
    const html = ms.map((m, idx) => {
        const dObj = new Date(m.ts);
        const dateKey = `${dObj.getFullYear()}-${dObj.getMonth()}-${dObj.getDate()}`;
        let dateDivider = '';
        if (dateKey !== lastDateKey) {
            lastDateKey = dateKey;
            dateDivider = `<div style="align-self:center;margin:14px 0 6px;padding:4px 12px;border-radius:999px;background:rgba(122,92,142,0.1);color:#6e6575;font-size:11px;font-weight:600;letter-spacing:0.2px">${esc(formatChatDate(m.ts))}</div>`;
        }

        const prev = ms[idx - 1];
        const next = ms[idx + 1];
        const prevDateKey = prev ? `${new Date(prev.ts).getFullYear()}-${new Date(prev.ts).getMonth()}-${new Date(prev.ts).getDate()}` : '';
        const nextDateKey = next ? `${new Date(next.ts).getFullYear()}-${new Date(next.ts).getMonth()}-${new Date(next.ts).getDate()}` : '';

        const sameAsPrev = !!(prev && prev.mine === m.mine && prevDateKey === dateKey);
        const sameAsNext = !!(next && next.mine === m.mine && nextDateKey === dateKey);
        const isLastInGroup = !sameAsNext;
        const isVeryLastMine = m.mine && idx === ms.length - 1;

        const isPureMedia = !!m.mediaUrl && !m.text;
        const rowClasses = ['msg-row'];
        if (m.mine) rowClasses.push('mine');
        if (isPureMedia) rowClasses.push('pure-media');
        if (sameAsPrev) rowClasses.push('has-prev');
        if (sameAsNext) rowClasses.push('has-next');
        if (isLastInGroup) rowClasses.push('is-last');

        let mediaHtml = '';
        if (m.mediaUrl && m.mediaType === 'image') {
            mediaHtml = `<img src="${esc(m.mediaUrl)}" alt="Foto" data-media-idx="${idx}" class="chat-clickable-img" style="max-width:230px;max-height:250px;border-radius:16px;display:block;margin-bottom:${m.text ? '6px' : '0'};cursor:zoom-in;object-fit:cover">`;
        } else if (m.mediaUrl && m.mediaType === 'video') {
            mediaHtml = `<video src="${esc(m.mediaUrl)}" controls playsinline style="max-width:240px;max-height:250px;border-radius:16px;display:block;margin-bottom:${m.text ? '6px' : '0'};background:#000"></video>`;
        }

        const bubbleStyle = isPureMedia ? 'background:transparent;padding:0;' : '';

        let statusLine = '';
        if (isLastInGroup) {
            const readText = isVeryLastMine ? (m.status === 'read' ? ' · Dibaca' : ' · Terkirim') : '';
            statusLine = `<div class="msg-status">${hm(m.ts)}${readText}</div>`;
        }

        return `${dateDivider}<div class="${rowClasses.join(' ')}">
      <div class="${m.mine ? 'bubble mine' : 'bubble'}" style="${bubbleStyle}">
        ${mediaHtml}
        ${m.text ? `<span>${esc(m.text)}</span>` : ''}
      </div>
      ${statusLine}
    </div>`;
    }).join('');

    const typingHtml = state.typing[id]
        ? `<div class="msg-row is-last"><div class="bubble typing" style="color:#7A5C8E;font-size:18px;letter-spacing:3px;line-height:1;padding:10px 16px"><span style="display:inline-block;animation:typingDot 1s ease-in-out infinite">•</span><span style="display:inline-block;animation:typingDot 1s ease-in-out .15s infinite">•</span><span style="display:inline-block;animation:typingDot 1s ease-in-out .3s infinite">•</span></div></div>` : '';
                
    const box = $('#chatMessages');
    box.innerHTML = (html + typingHtml) || `<div class="empty-state" style="margin:auto"><b>Obrolan siap</b>Kirim pesan pertama ke temanmu sekarang!</div>`;

    box.querySelectorAll('.chat-clickable-img').forEach(img => {
        img.onclick = () => openMediaPreview(img.src);
    });

    box.scrollTop = box.scrollHeight;
}

async function sendMsg(id, text, media = null) {
    const cleanText = String(text || '').trim().slice(0, 300);
    const mediaUrl = media?.mediaUrl || '';
    const mediaType = media?.mediaType || '';
    if (!cleanText && !mediaUrl) return;

    lastTypingSentAt = 0;
    chats[id] = chats[id] || [];
    chats[id].push({
        text: cleanText,
        mediaUrl,
        mediaType,
        mine: true,
        ts: Date.now(),
        status: 'sent',
        seen: true
    });
    renderMessages();
    renderChats(true);

    if (me.id) {
        try {
            await fetch('/api/messages', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    senderId: me.id,
                    receiverId: id,
                    text: cleanText,
                    mediaUrl,
                    mediaType
                })
            });
            await fetchMessagesFromServer(id, true);
        } catch (e) { }
    }
}

/* ============================================================
   PERSON / CONNECT
   ============================================================ */
function openPerson(id) {
    const p = getPerson(id);
    if (!p) return;
    activePersonId = id;
    $('#personName').textContent = p.n;
    setAvatarEl($('#personAvatar'), p.avatarUrl, p.initial, p.color);
    $('#personMeta').textContent = `${p.age ? p.age + ' thn · ' : ''}${p.u}`;
    $('#personBio').textContent = p.b;
    $('#personInterests').innerHTML = p.i.map(x =>
        `<span class="${hasInt(x) ? 'sh' : ''}">${esc(x)}</span>`).join('');

    const sh = sharedWith(p);
    $('#personShared').innerHTML = sh.length
        ? `<small class="muted">Kalian sama-sama suka: <b>${sh.map(esc).join(', ')}</b></small>`
        : `<small class="muted">Belum ada minat yang sama.</small>`;

    updateConnectButton();
    showScreen('person');
}

function updateConnectButton() {
    const btn = $('#connectBtn');
    const chatBtn = $('#personChatBtn');
    if (!activePersonId || !btn) return;

    let declineBtn = document.getElementById('declineBtn');
    if (declineBtn) declineBtn.remove();

    if (connectionsState.connected.has(activePersonId)) {
        btn.textContent = '✓ Terhubung';
        btn.disabled = true;
        if (chatBtn) {
            chatBtn.disabled = false;
            chatBtn.textContent = 'Kirim pesan';
        }
    } else if (connectionsState.outgoing.has(activePersonId)) {
        btn.textContent = '⏳ Menunggu konfirmasi';
        btn.disabled = true;
        if (chatBtn) {
            chatBtn.disabled = true;
            chatBtn.textContent = 'Kirim pesan (tunggu konfirmasi)';
        }
    } else if (connectionsState.incoming.has(activePersonId)) {
        btn.textContent = '✓ Terima permintaan';
        btn.disabled = false;
        btn.insertAdjacentHTML('afterend', `<button type="button" class="secondary-button" id="declineBtn" onclick="respondConnect(${activePersonId}, 'decline', event)">✕ Tolak permintaan</button>`);
        if (chatBtn) {
            chatBtn.disabled = true;
            chatBtn.textContent = 'Terima dulu untuk chat';
        }
    } else {
        btn.textContent = '♡ Hubungkan';
        btn.disabled = false;
        if (chatBtn) {
            chatBtn.disabled = true;
            chatBtn.textContent = 'Hubungkan dulu untuk chat';
        }
    }
}

function refreshAfterConnect() {
    if (currentScreen === 'discover') renderDiscover();
    if (currentScreen === 'connections') renderConnections();
    if (currentScreen === 'search') renderSearch();
    if (currentScreen === 'messages') renderChats();
    if (currentScreen === 'notifications') renderNotifs();
    if (currentScreen === 'profile') renderProfile();
    updateConnectButton();
    refreshBadges();
}

async function connect(id, event) {
    if (event) event.stopPropagation();
    if (connectionsState.connected.has(id) || connectionsState.outgoing.has(id)) return;

    if (connectionsState.incoming.has(id)) {
        await respondConnect(id, 'accept', event);
        return;
    }

    connectionsState.outgoing.add(id);
    refreshAfterConnect();

    if (me.id) {
        try {
            const res = await fetch('/api/connections', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: me.id, targetId: id })
            });
            const data = await res.json();
            if (data.status === 'accepted') {
                connectionsState.outgoing.delete(id);
                connectionsState.connected.add(id);
                toast('Sekarang kalian terhubung');
            } else {
                toast('Permintaan terhubung terkirim');
            }
        } catch (e) { }
    }

    refreshAfterConnect();
}

async function respondConnect(senderId, action, event) {
    if (event) event.stopPropagation();
    if (!me.id) return;

    try {
        const res = await fetch('/api/connections/respond', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: me.id, senderId, action })
        });
        if (res.ok) {
            connectionsState.incoming.delete(senderId);
            if (action === 'accept') {
                connectionsState.connected.add(senderId);
                toast('Permintaan koneksi diterima');
            } else {
                toast('Permintaan koneksi ditolak');
            }
            await syncNotifsFromServer();
            refreshAfterConnect();
        }
    } catch (e) { }
}

function connectPerson() {
    if (!activePersonId) return;
    connect(activePersonId);
}

async function openChatFromPerson() {
    if (!activePersonId) return;
    if (!connectionsState.connected.has(activePersonId)) {
        toast('Harus saling terhubung (Accepted) dulu sebelum chat');
        return;
    }
    openChat(activePersonId);
}

/* ============================================================
   KONEKSI
   ============================================================ */
function renderConnections() {
    const list = connectionsList();
    $('#connectionsList').innerHTML = list.length
        ? list.map(c => suggestion(c.p)).join('')
        : '<div class="empty-state"><b>Belum ada koneksi</b>Connect dengan seseorang dulu.</div>';
    $('#connectionCount').textContent = list.length;
}

/* ============================================================
   PROFIL & MODAL EDIT PROFILE
   ============================================================ */
function openEditProfileModal() {
    const modal = $('#editProfileModal');
    if (!modal) return;
    pendingAvatarUrl = me.avatarUrl || '';
    setAvatarEl($('#editModalAvatar'), pendingAvatarUrl, ini(me.name || 'Pengguna'));
    $('#pName').value = me.name || '';
    $('#pBio').value = me.bio || '';
    modal.style.display = 'flex';
}

function closeEditProfileModal() {
    const modal = $('#editProfileModal');
    if (modal) modal.style.display = 'none';
    pendingAvatarUrl = null;
}

async function saveEditProfileModal() {
    const nextName = $('#pName').value.trim();
    if (!nextName) {
        toast('Nama tampilan tidak boleh kosong');
        return;
    }
    me.name = nextName;
    me.bio = $('#pBio').value.trim();
    if (pendingAvatarUrl !== null) {
        me.avatarUrl = pendingAvatarUrl;
    }
    syncMeToUI();
    await saveProfileToStorage();
    closeEditProfileModal();
    toast('Profil berhasil diperbarui');
}

function renderProfile() {
    const displayName = me.name || 'Tanpa nama';
    $('#profileName').textContent = displayName;
    $('#profileEmail').textContent = me.email || '';
    setAvatarEl($('#profileAvatar'), me.avatarUrl, ini(displayName));

    const bioEl = $('#profileBioText');
    if (bioEl) {
        bioEl.textContent = me.bio || 'Belum ada biodata singkat.';
    }

    const meta = [me.age ? me.age + ' thn' : '', me.city, me.gender].filter(Boolean).join(' · ');
    $('#profileMeta').textContent = meta ? '✦ ' + meta : '✦ Member Connected';

    $('#myInts').innerHTML = ALL.map((m, k) =>
        `<button type="button" class="chip-btn" aria-pressed="${me.ints.has(m)}" data-k="${k}">${esc(m)}</button>`
    ).join('');

    $$('#myInts [data-k]').forEach(b => b.onclick = async () => {
        const m = ALL[b.dataset.k];
        me.ints.has(m) ? me.ints.delete(m) : me.ints.add(m);
        renderProfile();
        await saveProfileToStorage();
    });

    $('#interestCount').textContent = me.ints.size;
    $('#connectionCount').textContent = connectionsList().length;
}

/* ============================================================
   MODERATION & STATUS AKUN (REAL-TIME DARI SQLITE)
   ============================================================ */
function showSuspendedScreen(name) {
    if (document.getElementById('suspendedOverlay')) return;
    document.body.insertAdjacentHTML('beforeend', `
        <div id="suspendedOverlay" class="suspended-overlay">
            <div class="suspended-card">
                <div class="suspended-brand">✦ Connected</div>
                <div class="suspended-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                        <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                    </svg>
                </div>
                <span class="suspended-pill">Akses Dibatasi</span>
                <h2>Akun Ditangguhkan</h2>
                <p>
                    Akses akun <b>${esc(name)}</b> sedang ditangguhkan sementara oleh Administrator Connected.
                </p>
                <div class="suspended-note">
                    Profilmu disembunyikan dari pencarian sekitar selama masa penangguhan berlangsung. Hubungi admin jika ini terjadi karena kekeliruan.
                </div>
                <button type="button" class="btn-suspended-logout" onclick="logoutFromSuspended()">
                    Keluar dari Akun
                </button>
            </div>
        </div>
    `);
}

function logoutFromSuspended() {
    const overlay = document.getElementById('suspendedOverlay');
    if (overlay) overlay.remove();
    logout();
}

async function verifyAccountStatusFromServer() {
    if (!me.email) return;
    try {
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: me.email, checkOnly: true })
        });
        const data = await res.json();

        if (res.status === 404) {
            localStorage.removeItem('connected_session');
            alert('Akun Anda telah dihapus oleh Administrator.');
            logout();
            return;
        }

        if (res.status === 403 && data.error === 'SUSPENDED') {
            showSuspendedScreen(data.user?.name || me.name);
            return;
        }

        const overlay = document.getElementById('suspendedOverlay');
        if (res.ok && overlay) {
            overlay.remove();
            toast('Akun Anda telah diaktifkan kembali');
        }
    } catch (e) { }
}

async function deleteMyAccount() {
    if (!confirm('Hapus akun secara permanen dari database? Semua data profil dan percakapanmu akan hilang.')) return;

    if (me.id) {
        try {
            await fetch(`/api/users/${me.id}`, { method: 'DELETE' });
        } catch (e) { }
    }

    localStorage.removeItem('connected_session');
    logout();
    toast('Akun berhasil dihapus permanen.');
}

/* ============================================================
   INISIALISASI
   ============================================================ */
document.addEventListener('DOMContentLoaded', async () => {
    loadProfileFromStorage();
    await syncInterestsListFromServer();

    if (me.id && me.email) {
        await verifyAccountStatusFromServer();
        await syncPeopleFromServer();
        await syncConnectionsFromServer();
        await syncChatsListFromServer();
        await syncNotifsFromServer();
    }

    syncMeToUI();
    refreshBadges();

    showScreen(me.onboarded && me.id ? 'discover' : 'login');

    // Login ke SQLite API
    $('#loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = $('#loginEmail').value.trim();
        const password = $('#loginPassword').value;
        if (!email || !password) return;

        try {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
            });
            const data = await res.json();

            if (res.status === 403 && data.error === 'SUSPENDED') {
                showSuspendedScreen(data.user?.name || email);
                return;
            }

            if (!res.ok) {
                toast(data.error || 'Email atau kata sandi salah.');
                return;
            }

            const u = data.user;
            me.id = Number(u.id);
            me.name = u.name;
            me.email = u.email;
            me.age = u.age || null;
            me.gender = u.gender || '';
            me.city = u.city || '';
            me.bio = u.bio || '';
            me.avatarUrl = u.avatar_url || '';
            me.ints = new Set(u.ints || []);
            me.onboarded = true;

            localStorage.setItem('connected_session', JSON.stringify({ ...u, onboarded: true }));
            applyLocationTimestamp(u.location_updated_at);
            if (valid()) await syncPeopleFromServer();
            await syncConnectionsFromServer();
            await syncChatsListFromServer();
            await syncNotifsFromServer();
            syncMeToUI();
            showScreen('discover');
            toast('Berhasil masuk');
        } catch (err) {
            toast('Server belum aktif. Jalankan node server.js dulu.');
        }
    });

    // Register ke SQLite API
    $('#registerForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = $('#regName').value.trim();
        const email = $('#regEmail').value.trim();
        const password = $('#regPassword').value;
        if (!name || !email || !password) return;

        try {
            const res = await fetch('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, email, password })
            });
            const data = await res.json();

            if (!res.ok) {
                toast(data.error || 'Gagal membuat akun');
                return;
            }

            me.id = Number(data.user.id);
            me.name = data.user.name;
            me.email = data.user.email;
            me.avatarUrl = '';
            me.onboarded = false;

            localStorage.setItem('connected_session', JSON.stringify({ ...data.user, onboarded: false }));
            syncMeToUI();
            openOnboarding(false);
            toast('Akun dibuat! Lengkapi profilmu.');
        } catch (err) {
            toast('Server belum aktif. Jalankan node server.js dulu.');
        }
    });

    // Kirim pesan & sinyal "sedang mengetik" saat mengetik di #messageInput
    $('#messageForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = $('#messageInput');
        if (!inp.value.trim() || !activeChatId) return;
        sendMsg(activeChatId, inp.value);
        inp.value = '';
    });

    const chatMediaBtn = $('#chatMediaBtn');
    const chatMediaInput = $('#chatMediaInput');
    if (chatMediaBtn && chatMediaInput) {
        chatMediaBtn.addEventListener('click', () => {
            if (!activeChatId) return;
            chatMediaInput.click();
        });
        chatMediaInput.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file || !activeChatId) return;
            try {
                toast('Mengirim media...');
                const media = await prepareChatMedia(file);
                const caption = $('#messageInput').value;
                $('#messageInput').value = '';
                await sendMsg(activeChatId, caption, media);
            } catch (err) {
                toast(err.message);
            } finally {
                e.target.value = '';
            }
        });
    }

    $('#messageInput').addEventListener('input', (e) => {
        if (!me.id || !activeChatId) return;
        const hasText = e.target.value.trim().length > 0;
        if (!hasText) {
            lastTypingSentAt = 0;
            sendTypingSignal(false);
            return;
        }
        const now = Date.now();
        if (now - lastTypingSentAt > 2000) {
            lastTypingSentAt = now;
            sendTypingSignal(true);
        }
    });

    // Cari percakapan
    $('#chatFilter').addEventListener('input', () => renderChats(true));

    // Pencarian teman
    $('#peopleFilter').addEventListener('input', renderSearch);
    $$('#screen-search .filter-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            $$('#screen-search .filter-chip').forEach(c => c.classList.remove('selected'));
            chip.classList.add('selected');
            state.filter = chip.dataset.filter;
            renderSearch();
        });
    });

    // Upload & preview foto di modal Edit Profile
    const avatarInp = $('#avatarInput');
    if (avatarInp) {
        avatarInp.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const compressed = await compressAvatarFile(file);
                pendingAvatarUrl = compressed;
                setAvatarEl($('#editModalAvatar'), pendingAvatarUrl, ini($('#pName').value || me.name || 'Pengguna'));
            } catch (err) {
                toast(err.message);
            } finally {
                e.target.value = '';
            }
        });
    }

    // Masa berlaku lokasi berjalan tiap menit
    setInterval(() => {
        if (state.age === null) return;
        const wasValid = valid();
        state.age++;
        if (wasValid && !valid()) toast('Lokasi kedaluwarsa');
        if (currentScreen === 'discover') renderDiscover();
    }, 60000);

    // Cek status akun, orang sekitar, badge pesan masuk & notifikasi dari server setiap 4 detik
    statusPollTimer = setInterval(async () => {
        if (me.id && !document.hidden) {
            verifyAccountStatusFromServer();
            if (valid()) await syncPeopleFromServer();
            await syncConnectionsFromServer();
            await syncChatsListFromServer();
            await syncNotifsFromServer();
            if (currentScreen === 'notifications') renderNotifs();
            refreshAfterConnect();
        }
    }, 4000);
    window.addEventListener('focus', () => {
        if (me.id) verifyAccountStatusFromServer();
    });

    // Cek pesan baru & status "sedang mengetik..." setiap 1,5 detik saat ruang chat terbuka
    chatPollTimer = setInterval(() => {
        if (!me.id || document.hidden) return;
        if (currentScreen === 'chat' && activeChatId) {
            fetchMessagesFromServer(activeChatId, false);
        }
    }, 1500);
});