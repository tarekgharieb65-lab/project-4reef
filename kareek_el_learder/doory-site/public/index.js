'use strict';
const S = { settings: null, places: [], today: '', nowMin: 0, sel: { place: null, date: null, slot: null }, av: null, busy: false, tickets: [] };

function banner(t) { const b = $('#banner'); b.textContent = t || ''; b.hidden = !t; }

function renderHead() {
  $('#head').innerHTML = headerHTML(S.settings, '<button class="search-launch" id="openDoctorSearch" type="button" aria-label="ابحث عن طبيب" title="ابحث عن طبيب"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.2 4.2"/></svg></button>');
  document.title = S.settings.siteName;
  const n = $('#notice'); n.hidden = !S.settings.notice; n.textContent = S.settings.notice || '';
}
function daysList() { const out = []; for (let i = 0; i < S.settings.daysAhead; i++) out.push(addDays(S.today, i)); return out; }
const place = () => S.places.find(p => p.id === S.sel.place);
const DOCTORS = {
  'العظام': ['دكتور احمد خالد', 'دكتور طارق غريب', 'دكتورة منه محمد يوسف', 'أي دكتور'],
  'مخ وأعصاب': ['دكتورة حور السيد رجب', 'الدكتور إسلام عزت مصطفى', 'الدكتور أيا محمد سعيد', 'أي دكتور'],
  'قلب': ['محمد خالد رضا', 'عبدالله شوكت', 'كارولوس جون رامي', 'أي دكتور'],
  'عيون': ['الدكتور محمد طارق نوح', 'الدكتور نوح محمد عبدربه', 'محمد خيري عبد الحميد', 'أي دكتور']
};
$('#fSpecialty').addEventListener('change', () => {
  const options = DOCTORS[$('#fSpecialty').value] || [];
  $('#fDoctor').innerHTML = '<option value="">اختر الطبيب</option>' + options.map(n => `<option>${esc(n)}</option>`).join('');
  $('#fDoctor').disabled = !options.length;
});

async function loadAvail() {
  const p = place();
  if (!p || !S.sel.date) { S.av = null; return renderSteps(); }
  try { S.av = await api(`/api/availability?placeId=${encodeURIComponent(p.id)}&date=${S.sel.date}`); } catch (e) { S.av = null; banner(e.message); }
  renderSteps();
}
function renderSteps() {
  const open = S.settings.bookingOpen && S.places.length > 0;
  $('#closedMsg').hidden = open;
  $('#closedMsg').textContent = !S.places.length ? 'الحجز لسه ما اتفتحش. ارجع بعد شوية.' : 'الحجز واقف حاليًا. ارجع بعد شوية.';
  $('#steps').hidden = !open;
  if (!open) return;
  if (!place()) S.sel.place = S.places[0].id;
  const p = place();
  $('#placeList').innerHTML = S.places.map(x => `<button type="button" class="place-card" data-place="${esc(x.id)}" aria-pressed="${x.id === S.sel.place}"><b>${esc(x.name)}</b><span class="muted small">${esc(x.address || '')}</span><span class="small">${esc(fmtT(x.openFrom))} إلى ${esc(fmtT(x.openTo))} · كل ${esc(x.slotMinutes)} دقيقة</span></button>`).join('');
  const days = daysList(), closed = d => p.closedWeekdays.includes(parseYmd(d).getDay());
  if (!S.sel.date || !days.includes(S.sel.date) || closed(S.sel.date)) {
    const first = days.find(d => !closed(d)); if (first !== S.sel.date) { S.sel.date = first || null; S.sel.slot = null; return loadAvail(); }
  }
  $('#dayList').innerHTML = days.map(d => { const cl = closed(d); return `<button type="button" class="chip" data-date="${d}" ${cl ? 'disabled' : ''} aria-pressed="${d === S.sel.date}"><span class="small">${d === S.today ? 'النهارده' : esc(fmtD(d, { weekday: 'long' }))}</span><span class="d">${parseYmd(d).getDate()}</span><span class="small">${cl ? 'إجازة' : esc(fmtD(d, { month: 'short' }))}</span></button>`; }).join('');
  const sl = $('#slotList');
  if (!S.sel.date) sl.innerHTML = '<p class="muted">مفيش أيام متاحة.</p>';
  else if (!S.av) sl.innerHTML = '<p class="muted">جاري التحميل…</p>';
  else {
    sl.innerHTML = S.av.slots.map(s => { const dis = s.past || s.free === 0;
      return `<button type="button" class="slot" data-slot="${s.start}" ${dis ? 'disabled' : ''} aria-pressed="${s.start === S.sel.slot}"><span class="t">${esc(fmtT(s.start))} – ${esc(fmtT(s.end))}</span><span class="r">${s.past ? 'عدّى' : s.free === 0 ? 'مكتمل' : 'متبقي ' + s.free}</span></button>`; }).join('') || '<p class="muted">مفيش مواعيد.</p>';
    const cur = S.av.slots.find(s => s.start === S.sel.slot); if (cur && (cur.past || cur.free === 0)) S.sel.slot = null;
  }
}
$('#placeList').addEventListener('click', e => { const b = e.target.closest('[data-place]'); if (!b) return; S.sel.place = b.dataset.place; S.sel.slot = null; S.sel.date = null; S.av = null; renderSteps(); loadAvail(); });
$('#dayList').addEventListener('click', e => { const b = e.target.closest('[data-date]'); if (!b || b.disabled) return; S.sel.date = b.dataset.date; S.sel.slot = null; S.av = null; renderSteps(); loadAvail(); });
$('#slotList').addEventListener('click', e => { const b = e.target.closest('[data-slot]'); if (!b || b.disabled) return; S.sel.slot = b.dataset.slot; renderSteps(); });

/* my tickets (codes saved in this browser) */
async function loadTickets() {
  const codes = JSON.parse(lsGet('doory.codes', '[]')).slice(0, 4); const out = [];
  for (const c of codes) {
    try { const r = await api('/api/lookup', { method: 'POST', body: { q: c } }); r.bookings.forEach(b => { if (b.date >= S.today) out.push(b); }); } catch {}
  }
  S.tickets = out; renderTickets();
  lsSet('doory.codes', JSON.stringify(out.map(b => b.code)));
}
function renderTickets() {
  const sec = $('#tickets'); sec.hidden = !S.tickets.length;
  sec.innerHTML = S.tickets.map(b => ticketHTML(b, S.settings.siteName, `<div class="t-actions"><a class="btn sm primary" target="_blank" rel="noopener" href="/ticket?code=${esc(b.code)}&print=1">طباعة التذكرة</a>${b.status === 'waiting' ? `<button type="button" class="btn sm danger" data-cancel="${esc(b.code)}">إلغاء الحجز</button>` : ''}</div>
    <p class="muted small t-hint">روح المكان في الميعاد، هتلاقي شاشة. اكتب رقم موبايلك أو الكود وهتطلعلك تذكرتك تطبعها وتدخل على طول.</p>`)).join('');
}
$('#tickets').addEventListener('click', async e => {
  const b = e.target.closest('[data-cancel]'); if (!b) return;
  armed(b, 'أكيد تلغي؟ اضغط تاني', async () => {
    try { await api('/api/cancel', { method: 'POST', body: { code: b.dataset.cancel, phone: lsGet('doory.phone') } }); toast('اتلغى الحجز'); await loadTickets(); await loadAvail(); }
    catch (err) { toast(err.message); }
  });
});

$('#btnBook').addEventListener('click', async () => {
  const msg = $('#bookMsg'), name = $('#fName').value.trim(), phone = $('#fPhone').value.trim();
  const age = Number($('#fAge').value);
  const gender = $('#fGender').value;
  const nationalId = $('#fNationalId').value.trim(), address = $('#fAddress').value.trim();
  const specialty = $('#fSpecialty').value, doctor = $('#fDoctor').value;
  if (S.busy) return;
  if (!S.sel.place || !S.sel.date || !S.sel.slot) return setMsg(msg, 'اختار المكان واليوم والميعاد الأول.', 'err');
  if (name.length < 2) return setMsg(msg, 'اكتب اسمك.', 'err');
  if (phone.replace(/\D/g, '').length < 10) return setMsg(msg, 'رقم الموبايل لازم يكون 10 أرقام على الأقل.', 'err');
  if (!Number.isInteger(age) || age < 1 || age > 120) return setMsg(msg, 'اكتب السن بشكل صحيح من 1 إلى 120 سنة.', 'err');
  if (!['ذكر', 'أنثى'].includes(gender)) return setMsg(msg, 'اختار الجنس أو النوع.', 'err');
  if (nationalId.replace(/\D/g, '').length !== 14) return setMsg(msg, 'الرقم القومي لازم يكون 14 رقمًا.', 'err');
  if (!address || !specialty || !doctor) return setMsg(msg, 'اكمل العنوان والتخصص واسم الطبيب.', 'err');
  S.busy = true; $('#btnBook').disabled = true; setMsg(msg, 'بنحجزلك…');
  try {
    const r = await api('/api/book', { method: 'POST', body: { placeId: S.sel.place, date: S.sel.date, slotStart: S.sel.slot, name, phone, age, gender, nationalId, address, specialty, doctor } });
    lsSet('doory.name', name); lsSet('doory.phone', phone);
    const codes = JSON.parse(lsGet('doory.codes', '[]')); codes.unshift(r.booking.code); lsSet('doory.codes', JSON.stringify(codes));
    S.sel.slot = null; setMsg(msg, '');
    await loadTickets(); toast('تم الحجز. تذكرتك فوق.'); window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) { setMsg(msg, e.message, 'err'); }
  finally { S.busy = false; $('#btnBook').disabled = false; loadAvail(); }
});

(async function start() {
  $('#fName').value = lsGet('doory.name'); $('#fPhone').value = lsGet('doory.phone');
  try {
    const d = await api('/api/public');
    Object.assign(S, { settings: d.settings, places: d.places, today: d.today, nowMin: d.nowMinutes });
  } catch (e) { $('#head').innerHTML = headerHTML({ siteName: 'دوري', tagline: '' }); banner(e.message); $('#bookSec').hidden = true; return; }
  renderHead(); renderSteps(); loadAvail(); loadTickets();
  setInterval(() => { if (!document.hidden && !S.busy) loadAvail(); }, 30000);
})();

/* welcome screen and doctor biography search */
document.body.classList.add('welcome-open');
$('#enterSite').addEventListener('click', () => {
  const welcome = $('#welcome');
  if (welcome.classList.contains('welcome--leaving')) return;
  welcome.classList.add('welcome--leaving');
  window.setTimeout(() => { welcome.hidden = true; document.body.classList.remove('welcome-open'); }, 500);
});
const searchBox = $('#doctorSearch'), searchInput = $('#doctorSearchInput'), searchResults = $('#doctorSearchResults');
document.addEventListener('click', e => {
  if (e.target.closest('#openDoctorSearch')) { searchBox.hidden = false; searchInput.focus(); }
});
$('#closeDoctorSearch').addEventListener('click', () => { searchBox.hidden = true; });
searchBox.addEventListener('click', e => { if (e.target === searchBox) searchBox.hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') searchBox.hidden = true; });
let doctorSearchTimer;
searchInput.addEventListener('input', () => {
  clearTimeout(doctorSearchTimer);
  const term = searchInput.value.trim();
  if (term.length < 2) { searchResults.innerHTML = '<p class="muted small">اكتب حرفين على الأقل للبحث.</p>'; return; }
  searchResults.innerHTML = '<p class="muted small">جاري البحث…</p>';
  doctorSearchTimer = setTimeout(async () => {
    try {
      const { doctors } = await api('/api/doctors/search?q=' + encodeURIComponent(term));
      searchResults.innerHTML = doctors.length ? doctors.map(d => `<article class="doctor-result"><h3>${esc(d.name)}</h3><p>${esc(d.bio)}</p></article>`).join('') : '<p class="empty">مفيش سيرة ذاتية بالاسم ده لسه.</p>';
    } catch (err) { searchResults.innerHTML = `<p class="msg err">${esc(err.message)}</p>`; }
  }, 250);
});
