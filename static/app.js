'use strict';
const $ = s => document.querySelector(s);
const ACCESS = {
  admin:   ['scan','daftar','log','warga','users'],
  petugas: ['scan','daftar','log'],
  kantor:  ['log','warga'],
};
const ROLE_LABEL = {admin:'Admin', petugas:'Petugas', kantor:'Kantor'};
const S = { user:null, token:null, view:null, stream:null, facing:'environment', shots:[], scanImg:null, dateFilter:'today' };

/* ---------- API (mode demo jika dibuka lewat file://) ---------- */
const DEMO = location.protocol === 'file:';
async function api(path, opt = {}) {
  if (DEMO) return mock(path, opt);
  const r = await fetch('/api' + path, {
    method: opt.method || 'GET',
    headers: {'Content-Type':'application/json', ...(S.token ? {Authorization:'Bearer ' + S.token} : {})},
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  if (!r.ok) {
    if (r.status === 401 && path !== '/login') { localStorage.removeItem('gw_token'); }
    const j = await r.json().catch(() => ({}));
    const msg = Array.isArray(j.detail) ? j.detail.map(d => d.msg).join(', ') : j.detail;
    throw new Error(msg || 'Server tidak merespons');
  }
  return r.json();
}
function mock(path, opt) {
  const db = JSON.parse(localStorage.getItem('demo_v2') || '{"w":[],"l":[],"u":[{"id":1,"username":"admin","nama":"Administrator","role":"admin","aktif":1}]}');
  const save = () => localStorage.setItem('demo_v2', JSON.stringify(db));
  const b = opt.body || {};
  if (path === '/login') return {token:'demo', user:{id:1, username:b.username || 'admin', nama:'Budi Petugas', role:'admin'}};
  if (path === '/me') return {id:1, username:'admin', nama:'Budi Petugas', role:'admin'};
  if (path === '/users' && opt.method === 'POST') { const u = {id:Date.now(), username:b.username, nama:b.nama, role:b.role, aktif:1}; db.u.push(u); save(); return u; }
  if (path === '/users') return db.u;
  if (path.startsWith('/users/')) { const id = +path.split('/')[2]; if (opt.method === 'DELETE') db.u = db.u.filter(x => x.id !== id); save(); return {ok:true}; }
  if (path === '/warga' && opt.method === 'POST') { db.w.push({id:Date.now(), nama:b.nama, nik:b.nik, foto:b.images[0], didaftarkan_oleh_nama:S.user?.nama || 'Admin', total_main:0, dibuat:new Date().toISOString()}); save(); return {id:1}; }
  if (path === '/warga') return db.w;
  if (path.startsWith('/warga/') && (!opt.method || opt.method === 'GET')) {
    const id = +path.split('/')[2];
    const w = db.w.find(x => x.id === id) || db.w[0];
    const logs = db.l.filter(x => x.warga_id === w?.id).reverse();
    return {id:w?.id || id, nama:w?.nama || 'Warga', nik:w?.nik || '-', foto:w?.foto || '', didaftarkan_oleh:w?.didaftarkan_oleh_nama || 'Admin', created_at:w?.dibuat || new Date().toISOString(), total_kunjungan:logs.length, riwayat:logs.map(l => ({waktu:l.waktu, petugas:l.petugas_nama, status:'Tercatat', foto:l.foto}))};
  }
  if (path.startsWith('/warga/')) { const id = +path.split('/')[2]; db.w = db.w.filter(x => x.id !== id); save(); return {ok:true}; }
  if (path === '/scan') {
    const w = db.w[db.w.length - 1];
    if (!w) return {status:'unknown', ms:0};
    const logs = db.l.filter(x => x.warga_id === w.id).reverse();
    return logs.length ? {status:'played', warga:w, last:logs[0], total_main:logs.length, main_hari_ini:logs.length, riwayat_terakhir:logs.slice(0,5), ms:35} : {status:'new', warga:w, similarity:.86, ms:32};
  }
  if (path === '/play') { const w = db.w.find(x => x.id === b.warga_id); const e = {id:Date.now(), warga_id:w.id, nama:w.nama, foto:b.image, waktu:new Date().toISOString(), petugas_nama:S.user?.nama || 'Admin'}; db.l.push(e); save(); return e; }
  if (path.startsWith('/log')) return [...db.l].reverse();
}

/* ---------- Util ---------- */
const todayWib = () => new Date().toLocaleDateString('en-CA', {timeZone:'Asia/Jakarta'});
const fmtTgl = iso => new Date(iso).toLocaleDateString('id-ID', {day:'numeric', month:'short', year:'numeric'});
const fmtJam = iso => new Date(iso).toLocaleTimeString('id-ID', {hour:'2-digit', minute:'2-digit', second:'2-digit'}).replace(/\./g, ':');
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }

/* ---------- Kamera ---------- */
async function startCam() {
  if (S.stream) return;
  const mirror = S.facing === 'user';
  $('#camScan').classList.toggle('mirror', mirror);
  $('#camReg').classList.toggle('mirror', mirror);
  try {
    S.stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:S.facing}, width:{ideal:640}, height:{ideal:480}}});
    $('#camScan').srcObject = S.stream; $('#camReg').srcObject = S.stream;
  } catch { toast('Kamera tidak bisa dibuka. Cek izin kamera di browser.'); }
}
function stopCam() { S.stream?.getTracks().forEach(t => t.stop()); S.stream = null; }
document.querySelectorAll('[data-flip]').forEach(b => b.onclick = () => {
  S.facing = S.facing === 'environment' ? 'user' : 'environment';
  stopCam(); startCam();
});
function snap(video) {
  const c = document.createElement('canvas');
  c.width = 640; c.height = Math.round(640 * (video.videoHeight || 480) / (video.videoWidth || 640));
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .8);
}

/* ---------- Navigasi ---------- */
function show(view) {
  if (!S.user || !ACCESS[S.user.role].includes(view)) return;
  S.view = view;
  document.querySelectorAll('.view').forEach(v => v.hidden = v.id !== 'v-' + view);
  document.querySelectorAll('.rail>button[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  (view === 'scan' || view === 'daftar') ? startCam() : stopCam();
  if (view === 'log') loadLog();
  if (view === 'warga') loadWarga();
  if (view === 'users') loadUsers();
}
document.querySelectorAll('.rail>button[data-view]').forEach(b => b.onclick = () => show(b.dataset.view));

/* ---------- Login ---------- */
function enterApp(user, token) {
  S.user = user; S.token = token;
  localStorage.setItem('gw_token', token);
  $('#login').hidden = true; $('#app').hidden = false;
  $('#whoUser').textContent = `${user.nama} · ${ROLE_LABEL[user.role]}`;
  $('#regByInfo').textContent = `Ambil 3 foto. Akan tercatat didaftarkan oleh: ${user.nama}.`;
  document.querySelectorAll('.rail>button[data-view]').forEach(b => b.hidden = !ACCESS[user.role].includes(b.dataset.view));
  show(ACCESS[user.role][0]);
}
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#btnLogin'); btn.disabled = true; btn.textContent = 'Memeriksa…'; $('#loginErr').hidden = true;
  try {
    const r = await api('/login', {method:'POST', body:{username:$('#uName').value.trim(), password:$('#uPass').value}});
    $('#uPass').value = '';
    enterApp(r.user, r.token);
  } catch (err) { $('#loginErr').textContent = err.message; $('#loginErr').hidden = false; }
  btn.disabled = false; btn.textContent = 'Masuk';
};
$('#logout').onclick = () => {
  stopCam(); S.token = S.user = null;
  localStorage.removeItem('gw_token');
  $('#app').hidden = true; $('#login').hidden = false;
};
(async function initAuth() {
  const saved = localStorage.getItem('gw_token');
  if (!saved) return;
  S.token = saved;
  try { enterApp(await api('/me'), saved); }
  catch { S.token = null; localStorage.removeItem('gw_token'); }
})();

/* ---------- Scan ---------- */
$('#btnScan').onclick = async () => {
  const btn = $('#btnScan'); btn.disabled = true; btn.textContent = 'Mencocokkan wajah…';
  try {
    const t0 = performance.now();
    S.scanImg = snap($('#camScan'));
    const r = await api('/scan', {method:'POST', body:{image:S.scanImg}});
    renderResult(r);
    $('#result').scrollIntoView({behavior:'smooth', block:'nearest'});
    $('#scanMs').textContent = `Selesai dalam ${Math.round(performance.now() - t0)} ms (server ${r.ms ?? 0} ms).`;
  } catch (err) { toast(err.message); }
  btn.disabled = false; btn.textContent = 'Scan sekarang';
};
async function submitPlay(wargaId) {
  try {
    const img = snap($('#camScan'));
    const e = await api('/play', {method:'POST', body:{warga_id:wargaId, image:img}});
    toast(`Tercatat pukul ${fmtJam(e.waktu)} oleh ${e.petugas_nama || S.user.nama}`);
    $('#result').hidden = true;
  } catch (err) { toast(err.message); }
}
function renderResult(r) {
  const ban = $('#resBanner'), act = $('#resActions'), badge = $('#resBadge'), hist = $('#resHistory');
  $('#result').hidden = false; act.innerHTML = ''; badge.hidden = true; hist.hidden = true; hist.innerHTML = '';
  if (r.status === 'noface') {
    ban.className = 'banner nof'; ban.textContent = 'Wajah tidak terdeteksi';
    $('#resPhoto').src = S.scanImg; $('#resName').textContent = 'Tidak ada wajah di kamera';
    $('#resDetail').textContent = 'Pastikan kamera tidak tertutup, wajah menghadap depan, dan cahaya cukup.';
    act.innerHTML = '<button class="btn primary" id="again" type="button">Scan ulang</button>';
    $('#again').onclick = () => { $('#result').hidden = true; $('#btnScan').click(); };
    return;
  }
  if (r.status === 'unknown') {
    ban.className = 'banner unk'; ban.textContent = 'Belum terdaftar';
    $('#resPhoto').src = S.scanImg; $('#resName').textContent = 'Wajah tidak ada di database';
    $('#resDetail').textContent = 'Daftarkan dulu sebelum dicatat.';
    act.innerHTML = '<button class="btn primary" id="goReg" type="button">Daftarkan sekarang</button>';
    $('#goReg').onclick = () => show('daftar');
    return;
  }
  const w = r.warga; $('#resName').textContent = w.nama;
  if (r.status === 'new') {
    ban.className = 'banner ok'; ban.textContent = 'Belum pernah';
    $('#resPhoto').src = w.foto;
    $('#resDetail').textContent = `Kemiripan ${Math.round(r.similarity * 100)}%`;
    act.innerHTML = '<button class="btn go" id="okPlay" type="button">Catat sekarang</button><button class="btn" id="cancel" type="button">Batal</button>';
    $('#okPlay').onclick = () => submitPlay(w.id);
    $('#cancel').onclick = () => $('#result').hidden = true;
  } else {
    ban.className = 'banner dup'; ban.textContent = 'Sudah pernah';
    badge.hidden = false;
    badge.textContent = `Sudah ${r.main_hari_ini ?? 1}x hari ini · Total ${r.total_main ?? 1}x`;
    $('#resPhoto').src = r.last.foto;
    const prevPetugas = r.riwayat_terakhir?.[0]?.petugas_nama || '-';
    $('#resDetail').innerHTML = `Terakhir: ${esc(fmtTgl(r.last.waktu))}, ${esc(fmtJam(r.last.waktu))}<br>Petugas: <b>${esc(prevPetugas)}</b>`;
    if (r.riwayat_terakhir?.length) {
      hist.hidden = false;
      hist.innerHTML = r.riwayat_terakhir.map(h => `<li><img alt="" src="${esc(h.foto)}"><span>${esc(fmtTgl(h.waktu))} ${esc(fmtJam(h.waktu))} · <b>${esc(h.petugas_nama)}</b></span></li>`).join('');
    }
    act.innerHTML = '<button class="btn go" id="okPlayAgain" type="button">Catat lagi (Foto baru)</button><button class="btn" id="cancel" type="button">Tutup</button>';
    $('#okPlayAgain').onclick = () => submitPlay(w.id);
    $('#cancel').onclick = () => $('#result').hidden = true;
  }
}

/* ---------- Daftar ---------- */
function renderShots() {
  const el = $('#shots'); el.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const d = document.createElement('div'); d.className = 'slot' + (S.shots[i] ? ' full' : '');
    if (S.shots[i]) { d.innerHTML = `<img alt="Foto ${i + 1}" src="${S.shots[i]}"><button type="button" aria-label="Hapus foto ${i + 1}">×</button>`;
      d.querySelector('button').onclick = () => { S.shots.splice(i, 1); renderShots(); }; }
    el.appendChild(d);
  }
  $('#btnSave').disabled = S.shots.length < 3;
  $('#btnShot').disabled = S.shots.length >= 3;
}
$('#btnShot').onclick = () => { if (S.shots.length < 3) { S.shots.push(snap($('#camReg'))); renderShots(); } };
$('#regForm').onsubmit = async e => {
  e.preventDefault(); $('#regErr').hidden = true;
  const btn = $('#btnSave'); btn.disabled = true; btn.textContent = 'Menyimpan…';
  try {
    await api('/warga', {method:'POST', body:{nama:$('#rName').value.trim(), nik:'', images:S.shots}});
    toast(`${$('#rName').value.trim()} sudah terdaftar`);
    S.shots = []; $('#regForm').reset(); renderShots();
  } catch (err) { $('#regErr').textContent = err.message; $('#regErr').hidden = false; }
  btn.textContent = 'Simpan warga'; btn.disabled = S.shots.length < 3;
};
renderShots();

/* ---------- Riwayat & Modal ---------- */
document.querySelectorAll('[data-df]').forEach(b => b.onclick = () => {
  S.dateFilter = b.dataset.df; $('#logDate').value = '';
  document.querySelectorAll('[data-df]').forEach(x => x.classList.toggle('on', x === b));
  loadLog();
});
$('#logDate').onchange = () => {
  if ($('#logDate').value) { S.dateFilter = $('#logDate').value; document.querySelectorAll('[data-df]').forEach(x => x.classList.remove('on')); loadLog(); }
};
async function loadLog() {
  const q = $('#logQ').value.trim();
  const tgl = S.dateFilter === 'today' ? todayWib() : (S.dateFilter === 'all' ? '' : S.dateFilter);
  $('#logBody').innerHTML = '<tr><td colspan="4" class="empty">Memuat riwayat…</td></tr>';
  try {
    const rows = await api(`/log?q=${encodeURIComponent(q)}&tanggal=${encodeURIComponent(tgl)}`);
    $('#logBody').innerHTML = rows.length ? rows.map(r =>
      `<tr><td data-label="Foto"><img class="thumb" alt="Foto ${esc(r.nama)}" src="${esc(r.foto)}" data-cap="${esc(r.nama)} · ${esc(fmtJam(r.waktu))}"></td><td data-label="Nama warga">${esc(r.nama)}</td><td data-label="Jam WIB">${esc(fmtJam(r.waktu))}</td><td data-label="Petugas">${esc(r.petugas_nama)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="empty">Belum ada riwayat pada filter ini.</td></tr>';
    document.querySelectorAll('#logBody img.thumb').forEach(img => img.onclick = () => {
      $('#modalImg').src = img.src; $('#modalCap').textContent = img.dataset.cap; $('#photoModal').hidden = false;
    });
  } catch { $('#logBody').innerHTML = '<tr><td colspan="4" class="empty err">Gagal memuat riwayat.</td></tr>'; }
}
function openLightbox(src, cap = '') {
  if (!src) return;
  $('#modalImg').src = src; $('#modalCap').textContent = cap; $('#photoModal').hidden = false;
}
$('#modalClose').onclick = () => $('#photoModal').hidden = true;
$('#photoModal').onclick = e => { if (e.target.id === 'photoModal') $('#photoModal').hidden = true; };
$('#wargaModalClose').onclick = () => $('#wargaModal').hidden = true;
$('#wargaModal').onclick = e => { if (e.target.id === 'wargaModal') $('#wargaModal').hidden = true; };
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#photoModal').hidden) $('#photoModal').hidden = true;
  else if (!$('#wargaModal').hidden) $('#wargaModal').hidden = true;
});
let qT; $('#logQ').oninput = () => { clearTimeout(qT); qT = setTimeout(loadLog, 250); };

/* ---------- Data Warga ---------- */
async function openWargaDetail(id) {
  try {
    const d = await api('/warga/' + id);
    $('#wmName').textContent = d.nama;
    $('#wmPhoto').src = d.foto;
    $('#wmPhoto').onclick = () => openLightbox(d.foto, d.nama);
    $('#wmMeta').innerHTML = `<div>NIK: <b>${esc(d.nik || '-')}</b></div><div>Didaftarkan oleh: <b>${esc(d.didaftarkan_oleh || '-')}</b></div><div>Tanggal daftar: <b>${esc(fmtTgl(d.created_at))}</b></div><div>Total kunjungan: <b>${esc(d.total_kunjungan)}x</b></div>`;
    $('#wmHist').innerHTML = d.riwayat.length ? d.riwayat.map(h => `<li><img alt="Foto kunjungan" src="${esc(h.foto)}" data-cap="${esc(d.nama)} · ${esc(fmtTgl(h.waktu))} ${esc(fmtJam(h.waktu))}"><span>${esc(fmtTgl(h.waktu))} ${esc(fmtJam(h.waktu))} · <b>${esc(h.petugas)}</b></span></li>`).join('') : '<li class="muted">Belum ada riwayat kunjungan.</li>';
    document.querySelectorAll('#wmHist img').forEach(img => img.onclick = () => openLightbox(img.src, img.dataset.cap));
    $('#wargaModal').hidden = false;
  } catch (err) { toast(err.message); }
}
async function loadWarga() {
  $('#wargaBody').innerHTML = '<tr><td colspan="6" class="empty">Memuat data warga…</td></tr>';
  try {
    const rows = await api('/warga');
    $('#wargaCount').textContent = `${rows.length} warga terdaftar`;
    $('#wargaBody').innerHTML = rows.length ? rows.map(w =>
      `<tr><td data-label="Foto"><img class="thumb" alt="Foto ${esc(w.nama)}" src="${esc(w.foto)}" data-cap="${esc(w.nama)}"></td><td data-label="Nama">${esc(w.nama)}</td><td data-label="NIK">${esc(w.nik || '-')}</td><td data-label="Didaftarkan oleh">${esc(w.didaftarkan_oleh_nama || '-')}</td><td data-label="Total kunjungan">${esc(w.total_main ?? 0)}x</td>
       <td data-label="Aksi"><div class="row-actions"><button class="btn sm" type="button" data-detail="${esc(w.id)}">Detail</button>${S.user.role === 'admin' ? `<button class="btn sm stop" type="button" data-del="${esc(w.id)}">Hapus</button>` : ''}</div></td></tr>`).join('')
      : '<tr><td colspan="6" class="empty">Belum ada warga terdaftar.</td></tr>';
    document.querySelectorAll('#wargaBody img.thumb').forEach(img => img.onclick = () => openLightbox(img.src, img.dataset.cap));
    document.querySelectorAll('[data-detail]').forEach(b => b.onclick = () => openWargaDetail(b.dataset.detail));
    document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Yakin hapus?'; return; }
      await api('/warga/' + b.dataset.del, {method:'DELETE'}); loadWarga();
    });
  } catch { $('#wargaBody').innerHTML = '<tr><td colspan="6" class="empty err">Gagal memuat data warga.</td></tr>'; }
}

/* ---------- Kelola Karyawan ---------- */
$('#userForm').onsubmit = async e => {
  e.preventDefault(); $('#userErr').hidden = true;
  try {
    await api('/users', {method:'POST', body:{nama:$('#fNama').value.trim(), username:$('#fUser').value.trim(), password:$('#fPass').value, role:$('#fRole').value}});
    toast('Karyawan ditambahkan'); $('#userForm').reset(); loadUsers();
  } catch (err) { $('#userErr').textContent = err.message; $('#userErr').hidden = false; }
};
async function loadUsers() {
  $('#usersBody').innerHTML = '<tr><td colspan="5" class="empty">Memuat daftar karyawan…</td></tr>';
  try {
    const rows = await api('/users');
    $('#usersBody').innerHTML = rows.map(u => {
      const isSelf = u.id === S.user.id;
      return `<tr><td data-label="Nama">${esc(u.nama)}</td><td data-label="Username">${esc(u.username)}</td><td data-label="Role">${esc(ROLE_LABEL[u.role])}</td><td data-label="Status">${u.aktif ? 'Aktif' : 'Nonaktif'}</td>
        <td data-label="Aksi"><div class="row-actions">
          <button class="btn sm" type="button" data-tog="${u.id}" data-act="${u.aktif ? 0 : 1}" ${isSelf ? 'disabled' : ''}>${u.aktif ? 'Nonaktifkan' : 'Aktifkan'}</button>
          <button class="btn sm" type="button" data-rst="${u.id}">Reset PW</button>
          <button class="btn sm stop" type="button" data-udel="${u.id}" ${isSelf ? 'disabled' : ''}>Hapus</button>
        </div></td></tr>`;
    }).join('');
    document.querySelectorAll('[data-tog]').forEach(b => b.onclick = async () => {
      await api('/users/' + b.dataset.tog, {method:'PATCH', body:{aktif:+b.dataset.act}}); loadUsers();
    });
    document.querySelectorAll('[data-rst]').forEach(b => b.onclick = async () => {
      const pw = prompt('Masukkan password baru:'); if (!pw) return;
      await api('/users/' + b.dataset.rst, {method:'PATCH', body:{password:pw}}); toast('Password diperbarui');
    });
    document.querySelectorAll('[data-udel]').forEach(b => b.onclick = async () => {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Yakin?'; return; }
      await api('/users/' + b.dataset.udel, {method:'DELETE'}); loadUsers();
    });
  } catch { $('#usersBody').innerHTML = '<tr><td colspan="5" class="empty err">Gagal memuat karyawan.</td></tr>'; }
}
