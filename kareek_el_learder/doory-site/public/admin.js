'use strict';
const S = { cfg: null, draft: null, dirty: false, today: '', tab: 'overview', bookings: [], poll: null };
const clone = o => JSON.parse(JSON.stringify(o));

function renderHead() {
  const s = S.cfg ? S.cfg.settings : { siteName: 'دوري', tagline: 'لوحة التحكم' };
  $('#head').innerHTML = headerHTML({ siteName: s.siteName, tagline: 'لوحة التحكم' });
  document.title = 'لوحة التحكم · ' + s.siteName;
}
function showLogin() { $('#loginView').hidden = false; $('#panelView').hidden = true; clearInterval(S.poll); renderHead(); $('#pw').focus(); }
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api('/api/admin/login', { method: 'POST', body: { password: $('#pw').value } }); $('#pw').value = ''; setMsg($('#loginMsg'), ''); await enter(); }
  catch (err) { setMsg($('#loginMsg'), err.message, 'err'); }
});
$('#btnLogout').onclick = async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch {} showLogin(); };

async function enter() {
  try { S.cfg = await api('/api/admin/config'); } catch (e) { if (e.status === 401) return showLogin(); toast(e.message); return; }
  S.today = S.cfg.today; S.draft = clone({ settings: S.cfg.settings, places: S.cfg.places }); S.dirty = false;
  $('#loginView').hidden = true; $('#panelView').hidden = false;
  if (!$('#ovDate').value) { $('#ovDate').value = S.today; $('#mDate').value = S.today; }
  renderHead(); fillSelects(); renderPlacesEd(); fillSettings(); setTab(S.tab);
  clearInterval(S.poll); S.poll = setInterval(() => { if (!document.hidden && ['overview', 'bookings'].includes(S.tab)) refresh(); }, 15000);
}
const places = () => S.cfg ? S.cfg.places : [];
function fillSelects() {
  for (const [id, all] of [['ovPlace', false], ['bfPlace', true], ['mPlace', false]]) {
    const sel = $('#' + id), v = sel.value;
    sel.innerHTML = (all ? '<option value="">كل الأماكن</option>' : '') + places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    if ([...sel.options].some(o => o.value === v)) sel.value = v;
  }
}
function setTab(t) {
  S.tab = t; $$('#tabs [data-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === t)));
  ['overview', 'bookings', 'places', 'settings', 'doctors'].forEach(k => $('#tab-' + k).hidden = k !== t);
  $('#saveBar').hidden = !(S.dirty && (t === 'places' || t === 'settings'));
  refresh();
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
async function refresh() {
  try {
    if (S.tab === 'overview') await renderOverview();
    if (S.tab === 'bookings') await renderBookings();
    if (S.tab === 'doctors') await renderDoctorBios();
  } catch (e) { if (e.status === 401) showLogin(); }
}
function dirty() { S.dirty = true; $('#saveBar').hidden = false; }

/* overview */
async function renderOverview() {
  const pid = $('#ovPlace').value, date = $('#ovDate').value || S.today;
  if (!pid) { $('#ovStats').innerHTML = ''; $('#ovOcc').innerHTML = '<p class="empty">أضف أول مكان من تبويب الأماكن.</p>'; return; }
  const o = await api(`/api/admin/overview?placeId=${encodeURIComponent(pid)}&date=${date}`);
  const c = o.counts;
  $('#ovStats').innerHTML = [['كل الحجوزات', c.total], ['محجوز', c.waiting], ['تمت الخدمة', c.done], ['ملغي', c.cancelled]].map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('');
  $('#ovOcc').innerHTML = o.closed ? '<p class="empty">المكان في إجازة اليوم ده.</p>' : o.slots.map(s => {
    const pct = Math.min(100, Math.round(s.used / s.capacity * 100));
    return `<div class="occ-row"><span>${esc(fmtT(s.start))} – ${esc(fmtT(s.end))}</span><div class="bar"><i class="${s.used >= s.capacity ? 'full' : ''}" style="width:${pct}%"></i></div><span class="c">${s.used}/${s.capacity}</span></div>`;
  }).join('');
}
$('#ovPlace').addEventListener('change', renderOverview); $('#ovDate').addEventListener('change', renderOverview);

/* bookings */
function bkQuery() {
  const p = new URLSearchParams();
  for (const [k, id] of [['q', 'bfQ'], ['placeId', 'bfPlace'], ['date', 'bfDate'], ['status', 'bfStatus']]) { const v = $('#' + id).value.trim(); if (v) p.set(k, v); }
  return p.toString();
}
let bkSeq = 0;
async function renderBookings() {
  const my = ++bkSeq, qs = bkQuery();
  $('#bfCsv').href = '/api/admin/export.csv' + (qs ? '?' + qs : '');
  const { bookings } = await api('/api/admin/bookings' + (qs ? '?' + qs : ''));
  if (my !== bkSeq) return;
  S.bookings = bookings;
  if (!bookings.length) { $('#bkTable').innerHTML = '<p class="empty" style="border:0">مفيش حجوزات بالفلاتر دي.</p>'; return; }
  $('#bkTable').innerHTML = `<table><thead><tr><th>الدور</th><th>الاسم</th><th>السن</th><th>الجنس</th><th>الموبايل</th><th>الرقم القومي</th><th>العنوان</th><th>التخصص</th><th>الطبيب</th><th>المكان</th><th>الميعاد</th><th>الكود</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>${bookings.map(b => `<tr>
  <td class="num">${esc(b.number)}</td><td>${esc(b.name)}</td><td>${b.age ?? '—'}</td><td>${esc(b.gender || '—')}</td><td><span class="mono">${esc(b.phone)}</span></td><td><span class="mono">${esc(b.nationalId || '—')}</span></td><td>${esc(b.address || '—')}</td><td>${esc(b.specialty || '—')}</td><td>${esc(b.doctor || '—')}</td><td>${esc(b.placeName)}</td>
  <td>${esc(fmtD(b.date, { weekday: 'short', day: 'numeric', month: 'short' }))}<br><span class="muted small">${esc(fmtT(b.slotStart))} – ${esc(fmtT(b.slotEnd))}</span></td>
  <td><span class="mono">${esc(b.code)}</span></td><td><span class="pill ${esc(b.status)}">${STATUS[b.status] || ''}</span></td>
  <td><div class="rowbtns">${b.status === 'waiting' ? `<button class="btn sm" data-act="done" data-id="${b.id}">تمت</button><button class="btn sm" data-act="cancel" data-id="${b.id}">إلغاء</button>` : `<button class="btn sm" data-act="wait" data-id="${b.id}">رجوع للانتظار</button>`}<button class="btn sm danger" data-act="del" data-id="${b.id}">حذف</button></div></td></tr>`).join('')}</tbody></table>`;
}
async function patch(id, status) { try { await api('/api/admin/bookings/' + id, { method: 'PATCH', body: { status } }); await refresh(); } catch (e) { toast(e.message); } }
$('#bkTable').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return; const id = b.dataset.id, a = b.dataset.act;
  if (a === 'done') patch(id, 'done'); else if (a === 'cancel') patch(id, 'cancelled'); else if (a === 'wait') patch(id, 'waiting');
  else if (a === 'del') armed(b, 'أكيد؟', async () => { try { await api('/api/admin/bookings/' + id, { method: 'DELETE' }); toast('اتمسح الحجز'); await refresh(); } catch (err) { toast(err.message); } });
});
let fT; ['bfQ', 'bfPlace', 'bfDate', 'bfStatus'].forEach(id => $('#' + id).addEventListener('input', () => { clearTimeout(fT); fT = setTimeout(refresh, 250); }));
$('#bfToday').onclick = () => { $('#bfDate').value = S.today; refresh(); };
$('#bfAll').onclick = () => { $('#bfDate').value = ''; refresh(); };

/* manual booking */
async function fillManualSlots() {
  const pid = $('#mPlace').value, d = $('#mDate').value || S.today, sel = $('#mSlot');
  if (!pid) { sel.innerHTML = ''; return; }
  try {
    const av = await api(`/api/availability?placeId=${encodeURIComponent(pid)}&date=${d}`);
    sel.innerHTML = av.slots.map(s => `<option value="${s.start}" ${s.free === 0 ? 'disabled' : ''}>${esc(fmtT(s.start))} – ${esc(fmtT(s.end))} (${s.free === 0 ? 'مكتمل' : 'متبقي ' + s.free})</option>`).join('');
  } catch { sel.innerHTML = ''; }
}
$('#mPlace').addEventListener('change', fillManualSlots); $('#mDate').addEventListener('change', fillManualSlots);
document.querySelector('details.manual').addEventListener('toggle', e => { if (e.target.open) fillManualSlots(); });
$('#mAdd').onclick = async () => {
  const msg = $('#mMsg');
  try {
    const r = await api('/api/admin/bookings', { method: 'POST', body: { placeId: $('#mPlace').value, date: $('#mDate').value, slotStart: $('#mSlot').value, name: $('#mName').value, phone: $('#mPhone').value } });
    setMsg(msg, 'اتضاف. رقم الدور ' + r.booking.number + ' والكود ' + r.booking.code, 'ok'); $('#mName').value = ''; $('#mPhone').value = ''; fillManualSlots(); refresh();
  } catch (e) { setMsg(msg, e.message, 'err'); }
};

/* places editor */
function renderPlacesEd() {
  const ps = S.draft.places;
  $('#placesEd').innerHTML = ps.length ? ps.map((p, i) => `<div class="pcard" data-i="${i}">
    <div class="pgrid"><label>اسم المكان<input data-f="name" value="${esc(p.name)}" maxlength="80"></label><label>العنوان<input data-f="address" value="${esc(p.address || '')}" maxlength="200"></label></div>
    <div class="pgrid">
      <label>بداية الشغل<input type="time" data-f="openFrom" value="${esc(p.openFrom)}"></label>
      <label>نهاية الشغل<input type="time" data-f="openTo" value="${esc(p.openTo)}"></label>
      <label>مدة الميعاد<select data-f="slotMinutes">${[10, 15, 20, 30, 45, 60, 90, 120].map(m => `<option value="${m}" ${+p.slotMinutes === m ? 'selected' : ''}>${m} دقيقة</option>`).join('')}</select></label>
      <label>عدد الأشخاص في الميعاد<input type="number" min="1" max="500" data-f="capacity" value="${esc(p.capacity)}"></label>
    </div>
    <div><p class="small muted" style="margin-bottom:6px">أيام الإجازة</p><div class="days7">${WD.map(([n, l]) => `<label><input type="checkbox" data-wd="${n}" ${(p.closedWeekdays || []).includes(n) ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div><button type="button" class="btn sm danger" data-del="${i}">حذف المكان</button></div></div>`).join('') : '<p class="empty">مفيش أماكن. اضغط إضافة مكان.</p>';
}
$('#placesEd').addEventListener('input', e => {
  const card = e.target.closest('.pcard'), f = e.target.dataset.f; if (!card || !f) return;
  S.draft.places[+card.dataset.i][f] = ['slotMinutes', 'capacity'].includes(f) ? +e.target.value : e.target.value; dirty();
});
$('#placesEd').addEventListener('change', e => {
  const card = e.target.closest('.pcard'); if (!card) return; const p = S.draft.places[+card.dataset.i];
  if (e.target.dataset.wd !== undefined) { const n = +e.target.dataset.wd, set = new Set(p.closedWeekdays || []); e.target.checked ? set.add(n) : set.delete(n); p.closedWeekdays = [...set]; dirty(); }
});
$('#placesEd').addEventListener('click', e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  armed(b, 'أكيد؟ هتتمسح حجوزاته', () => { S.draft.places.splice(+b.dataset.del, 1); dirty(); renderPlacesEd(); });
});
$('#addPlace').onclick = () => {
  const id = 'p_' + Array.from(crypto.getRandomValues(new Uint8Array(5)), x => x.toString(36)).join('').slice(0, 10);
  S.draft.places.push({ id, name: 'مكان جديد', address: '', openFrom: '09:00', openTo: '17:00', slotMinutes: 30, capacity: 4, closedWeekdays: [5] }); dirty(); renderPlacesEd();
};

/* doctors' biographies */
async function renderDoctorBios() {
  const { doctors } = await api('/api/admin/doctors');
  $('#doctorBioList').innerHTML = doctors.length ? doctors.map(d => `<article class="doctor-bio-card"><div><h3>${esc(d.name)}</h3><p>${esc(d.bio)}</p></div><button type="button" class="btn sm danger" data-delete-bio="${d.id}">حذف</button></article>`).join('') : '<p class="empty">لسه مفيش سير ذاتية مضافة.</p>';
}
$('#doctorBioForm').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#doctorBioMsg');
  try {
    await api('/api/admin/doctors', { method: 'POST', body: { name: $('#doctorBioName').value, bio: $('#doctorBioText').value } });
    $('#doctorBioName').value = ''; $('#doctorBioText').value = ''; setMsg(msg, 'اتضافت السيرة الذاتية.', 'ok'); await renderDoctorBios();
  } catch (err) { setMsg(msg, err.message, 'err'); }
});
$('#doctorBioList').addEventListener('click', e => {
  const b = e.target.closest('[data-delete-bio]'); if (!b) return;
  armed(b, 'متأكد من الحذف؟ اضغط تاني', async () => {
    try { await api('/api/admin/doctors/' + b.dataset.deleteBio, { method: 'DELETE' }); toast('اتحذفت السيرة الذاتية'); await renderDoctorBios(); }
    catch (err) { toast(err.message); }
  });
});

/* settings */
function fillSettings() { const d = S.draft.settings; $('#sName').value = d.siteName; $('#sTag').value = d.tagline; $('#sDays').value = d.daysAhead; $('#sNotice').value = d.notice || ''; $('#sOpen').checked = !!d.bookingOpen; }
$('#tab-settings').addEventListener('input', e => {
  const d = S.draft.settings, id = e.target.id;
  if (id === 'sName') d.siteName = e.target.value; else if (id === 'sTag') d.tagline = e.target.value;
  else if (id === 'sDays') d.daysAhead = Math.min(30, Math.max(1, +e.target.value || 1));
  else if (id === 'sNotice') d.notice = e.target.value; else if (id === 'sOpen') d.bookingOpen = e.target.checked; else return;
  dirty();
});
$('#btnClean').onclick = function () {
  armed(this, 'أكيد؟ اضغط تاني', async () => {
    try { const r = await api('/api/admin/cleanup', { method: 'POST' }); setMsg($('#cleanMsg'), 'اتمسح ' + r.deleted + ' حجز.', 'ok'); } catch (e) { setMsg($('#cleanMsg'), e.message, 'err'); }
  });
};
$('#btnRevert').onclick = () => { S.draft = clone({ settings: S.cfg.settings, places: S.cfg.places }); S.dirty = false; $('#saveBar').hidden = true; renderPlacesEd(); fillSettings(); };
$('#btnSave').onclick = async () => {
  try {
    S.cfg = await api('/api/admin/config', { method: 'PUT', body: S.draft });
    S.draft = clone({ settings: S.cfg.settings, places: S.cfg.places }); S.dirty = false; $('#saveBar').hidden = true;
    renderHead(); fillSelects(); renderPlacesEd(); fillSettings(); toast('اتحفظت التعديلات');
  } catch (e) { toast(e.message); }
};

(async function () {
  let me = { admin: false };
  try { me = await api('/api/admin/me'); } catch {}
  if (me.admin) await enter(); else showLogin();
})();
