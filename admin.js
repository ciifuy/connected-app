/* ============================================================
   CONNECTED — admin.js (Terhubung ke SQLite Backend API)
   ============================================================ */

const adminState = {
  loggedIn: false,
  token: '',
  email: 'admin@connected.com',
  mergedUsers: [],
  interests: [],
  reports: [],
  totalConnections: 0
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function adminHeaders(extra = {}) {
  return adminState.token
    ? { ...extra, Authorization: `Bearer ${adminState.token}` }
    : extra;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 2400);
}

function showAdminScreen(name) {
  if (!adminState.loggedIn && name !== 'login') name = 'login';

  document.body.classList.toggle('auth-mode', name === 'login');
  $$('.screen').forEach(s => s.classList.remove('active'));
  const target = document.getElementById('screen-' + name);
  if (target) target.classList.add('active');

  $$('.side-item, .nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.screen === name);
  });

  const bottomNav = $('#bottomNav');
  if (bottomNav) bottomNav.style.display = name === 'login' ? 'none' : 'flex';

  if (adminState.loggedIn) fetchAndRenderAdmin();
}

async function fetchAndRenderAdmin() {
  try {
    const res = await fetch('/api/admin/overview', { headers: adminHeaders() });
    if (!res.ok) throw new Error('Gagal mengambil data dari server');
    const data = await res.json();

    adminState.mergedUsers = (data.users || []).map(u => ({
      ...u,
      n: u.name,
      i: Array.isArray(u.ints) ? u.ints : [],
      d: u.d ?? 500
    }));
    adminState.interests = data.interests || [];
    adminState.reports = data.reports || [];
    adminState.totalConnections = data.totalConnections || 0;

    renderAdminAll();
  } catch (err) {
    console.error('Gagal memuat data admin:', err);
  }
}

function renderAdminAll() {
  const allUsers = adminState.mergedUsers;

  $('#statTotalUsers').textContent = allUsers.length;
  $('#statActiveLoc').textContent = allUsers.filter(u => u.status === 'active').length;
  $('#statConnections').textContent = adminState.totalConnections;
  $('#statInterests').textContent = adminState.interests.length;

  $('#badgeUsers').textContent = allUsers.length;
  const openReports = adminState.reports.filter(r => r.status === 'open').length;
  $('#badgeReports').textContent = openReports;
  $('#badgeReports').classList.toggle('on', openReports > 0);

  $('#recentUsersList').innerHTML = allUsers.slice(0, 4).map(u => `
    <div class="admin-row">
      <div class="admin-row-left" onclick="openAdminUserDetail('${u.id}')" style="cursor:pointer;flex:1;" title="Klik untuk melihat profil lengkap">
        <div class="avatar" style="background:var(--lav);color:var(--purple)">${esc(u.n[0])}</div>
        <div class="admin-row-info">
          <b>${esc(u.n)}</b>
          <small>${esc(u.u)} · ${u.i.slice(0, 2).map(esc).join(', ') || 'Belum ada minat'}</small>
        </div>
      </div>
      <span class="badge-status ${u.status === 'active' ? 'ok' : 'warn'}">
        ${u.status === 'active' ? 'Aktif' : 'Suspend'}
      </span>
    </div>
  `).join('') || '<p class="muted">Belum ada pengguna terdaftar.</p>';

  const q = ($('#adminUserSearch')?.value || '').trim().toLowerCase();
  const filtered = allUsers.filter(u =>
    !q || u.n.toLowerCase().includes(q) || (u.u || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q) || u.i.some(x => x.toLowerCase().includes(q))
  );

  $('#adminUsersTable').innerHTML = filtered.map(u => `
    <div class="admin-row">
      <div class="admin-row-left" onclick="openAdminUserDetail('${u.id}')" style="cursor:pointer;flex:1;" title="Klik untuk melihat profil lengkap">
        <div class="avatar" style="background:var(--lav);color:var(--purple)">${esc(u.n[0])}</div>
        <div class="admin-row-info">
          <b>${esc(u.n)}</b>
          <small>${esc(u.u)} · ${esc(u.email)}</small>
        </div>
      </div>
      <div class="admin-row-actions">
        <span class="badge-status ${u.status === 'active' ? 'ok' : 'warn'}">${u.status === 'active' ? 'Aktif' : 'Suspend'}</span>
        <button class="${u.status === 'active' ? 'btn-danger-sm' : 'btn-neutral-sm'}" onclick="toggleUserStatus(${u.id}, '${u.n.replace(/'/g, "\\'")}')">
          ${u.status === 'active' ? 'Suspend' : 'Aktifkan'}
        </button>
        <button class="btn-delete-icon" onclick="deleteUser(${u.id}, '${u.n.replace(/'/g, "\\'")}')" title="Hapus akun permanen">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      </div>
    </div>
  `).join('') || '<p class="muted">Pengguna tidak ditemukan.</p>';

  $('#adminInterestsList').innerHTML = adminState.interests.map(item => `
    <span class="admin-chip">
      ${esc(item.name)}
      <button type="button" onclick="removeInterest(${item.id}, '${item.name.replace(/'/g, "\\'")}')" title="Hapus">×</button>
    </span>
  `).join('');

  $('#adminReportsList').innerHTML = adminState.reports.map(r => `
    <div class="admin-row">
      <div class="admin-row-info">
        <b>Laporan terhadap ${esc(r.target)}</b>
        <small>Pelapor: ${esc(r.reporter)} · Alasan: ${esc(r.reason)}</small>
      </div>
      ${r.status === 'open'
        ? `<button class="btn-neutral-sm" onclick="resolveReport(${r.id})">Tandai Selesai</button>`
        : `<span class="badge-status ok">Selesai</span>`}
    </div>
  `).join('') || '<p class="muted">Belum ada laporan masuk.</p>';
}

async function toggleUserStatus(id, name) {
  try {
    const res = await fetch(`/api/admin/users/${id}/status`, { method: 'PATCH', headers: adminHeaders() });
    const data = await res.json();
    if (res.ok) {
      await fetchAndRenderAdmin();
      toast(data.status === 'suspended' ? `Akun ${name} ditangguhkan` : `Akun ${name} diaktifkan kembali`);
    }
  } catch (err) {
    toast('Gagal memperbarui status pengguna');
  }
}

async function deleteUser(id, name) {
  if (!confirm(`Hapus permanen akun "${name}" dari database? Tindakan ini tidak bisa dibatalkan.`)) return;
  try {
    const res = await fetch(`/api/users/${id}`, { method: 'DELETE', headers: adminHeaders() });
    if (res.ok) {
      closeAdminUserDetail();
      await fetchAndRenderAdmin();
      toast(`Akun "${name}" berhasil dihapus permanen`);
    }
  } catch (err) {
    toast('Gagal menghapus akun pengguna');
  }
}

function openAdminUserDetail(id) {
  const u = (adminState.mergedUsers || []).find(x => String(x.id) === String(id));
  if (!u) return;

  closeAdminUserDetail();
  const escapedName = u.n.replace(/'/g, "\\'");
  const interestsHtml = (u.i && u.i.length)
    ? u.i.map(tag => `<span class="detail-chip">${esc(tag)}</span>`).join('')
    : '<span class="muted" style="font-size:12px;">Belum memilih minat</span>';

  document.body.insertAdjacentHTML('beforeend', `
    <div id="adminUserModal" class="admin-modal-overlay" onclick="if(event.target===this) closeAdminUserDetail()">
      <div class="admin-modal-card">
        <button type="button" class="admin-modal-close" onclick="closeAdminUserDetail()" title="Tutup">×</button>

        <div class="admin-modal-header">
          <div class="admin-modal-avatar">${esc(u.n[0].toUpperCase())}</div>
          <div>
            <span class="badge-status ${u.status === 'active' ? 'ok' : 'warn'}" style="margin-bottom:6px;display:inline-block;">
              ${u.status === 'active' ? 'Akun Aktif' : 'Akun Ditangguhkan'}
            </span>
            <h3>${esc(u.n)}</h3>
            <p class="admin-modal-sub">${esc(u.email || 'Email tidak tersedia')}</p>
          </div>
        </div>

        <div class="admin-modal-grid">
          <div class="detail-box">
            <small>Usia</small>
            <b>${u.age ? esc(u.age) + ' tahun' : '—'}</b>
          </div>
          <div class="detail-box">
            <small>Gender</small>
            <b>${esc(u.gender || '—')}</b>
          </div>
          <div class="detail-box">
            <small>Kota / Jurusan</small>
            <b>${esc(u.city || u.u || '—')}</b>
          </div>
          <div class="detail-box">
            <small>ID Database</small>
            <b>#${esc(u.id)}</b>
          </div>
        </div>

        <div class="admin-modal-section">
          <small>Bio Profil</small>
          <p class="detail-bio">${esc(u.bio || 'Belum ada bio.')}</p>
        </div>

        <div class="admin-modal-section">
          <small>Minat (${u.i ? u.i.length : 0})</small>
          <div class="detail-chips">${interestsHtml}</div>
        </div>

        <div class="admin-modal-footer">
          <button type="button" class="${u.status === 'active' ? 'btn-danger-sm' : 'btn-neutral-sm'}" style="flex:1;height:40px;"
            onclick="toggleUserStatus(${u.id}, '${escapedName}').then(() => openAdminUserDetail(${u.id}));">
            ${u.status === 'active' ? 'Suspend Akun' : 'Aktifkan Kembali'}
          </button>
          <button type="button" class="btn-modal-delete" onclick="deleteUser(${u.id}, '${escapedName}')">
            Hapus Permanen
          </button>
        </div>
      </div>
    </div>
  `);
}

function closeAdminUserDetail() {
  const modal = document.getElementById('adminUserModal');
  if (modal) modal.remove();
}

async function removeInterest(id, name) {
  try {
    await fetch(`/api/admin/interests/${id}`, { method: 'DELETE', headers: adminHeaders() });
    await fetchAndRenderAdmin();
    toast(`Minat "${name}" dihapus`);
  } catch (err) {
    toast('Gagal menghapus minat');
  }
}

async function resolveReport(id) {
  try {
    await fetch(`/api/admin/reports/${id}/resolve`, { method: 'PATCH', headers: adminHeaders() });
    await fetchAndRenderAdmin();
    toast('Laporan ditandai selesai');
  } catch (err) {
    toast('Gagal menyelesaikan laporan');
  }
}

function adminLogout() {
  adminState.loggedIn = false;
  adminState.token = '';
  closeAdminUserDetail();
  showAdminScreen('login');
  toast('Keluar dari panel admin');
}

document.addEventListener('DOMContentLoaded', () => {
  $('#adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#adminEmail').value.trim();
    const password = $('#adminPass').value.trim();
    if (!email || !password) return;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await res.json();

      if (!res.ok || data.user?.role !== 'admin') {
        toast(data.error || 'Email atau password admin salah');
        return;
      }

      adminState.loggedIn = true;
      adminState.token = data.token || '';
      adminState.email = data.user.email;
      $('#adminSideEmail').textContent = data.user.email;
      showAdminScreen('dashboard');
      toast('Selamat datang, Admin');
    } catch (err) {
      toast('Server backend belum aktif (jalankan node server.js)');
    }
  });

  $('#adminUserSearch').addEventListener('input', renderAdminAll);

  $('#addInterestForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('#newInterestInput');
    const name = inp.value.trim();
    if (!name) return;

    if (adminState.interests.some(x => x.name.toLowerCase() === name.toLowerCase())) {
      toast('Minat tersebut sudah ada');
      return;
    }

    try {
      await fetch('/api/admin/interests', {
        method: 'POST',
        headers: adminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name })
      });
      inp.value = '';
      await fetchAndRenderAdmin();
      toast(`Minat "${name}" ditambahkan`);
    } catch (err) {
      toast('Gagal menambahkan minat');
    }
  });

  const toggleBtn = $('#toggleAdminPass');
  const passInput = $('#adminPass');
  if (toggleBtn && passInput) {
    const eyeOpen = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`;
    const eyeOff = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>`;

    toggleBtn.addEventListener('click', () => {
      const isHidden = passInput.type === 'password';
      passInput.type = isHidden ? 'text' : 'password';
      toggleBtn.innerHTML = isHidden ? eyeOff : eyeOpen;
    });
  }

  const syncAdminView = async () => {
    if (adminState.loggedIn) {
      await fetchAndRenderAdmin();
      const modal = document.getElementById('adminUserModal');
      if (modal) {
        const stillExists = adminState.mergedUsers.some(u => modal.innerHTML.includes(esc(u.email)));
        if (!stillExists) closeAdminUserDetail();
      }
    }
  };

  window.addEventListener('focus', syncAdminView);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncAdminView();
  });

  showAdminScreen('login');
});