'use strict';
let settings = { siteName: 'دوري', tagline: '' }, idleT;
function resetIdle() { clearTimeout(idleT); idleT = setTimeout(() => { $('#kq').value = ''; $('#kRes').innerHTML = ''; setMsg($('#kMsg'), ''); }, 90000); }
['click', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, resetIdle, { passive: true }));

async function search() {
  const q = $('#kq').value.trim(), msg = $('#kMsg'), res = $('#kRes');
  if (!q) return;
  setMsg(msg, 'بندوّر…'); res.innerHTML = '';
  try {
    const { bookings } = await api('/api/lookup', { method: 'POST', body: { q } });
    if (!bookings.length) { setMsg(msg, 'مفيش حجز بالرقم ده. اتأكد من الرقم أو الكود.', 'err'); return; }
    setMsg(msg, '');
    res.innerHTML = bookings.map(b => ticketHTML(b, settings.siteName, `<div class="t-actions"><button type="button" class="btn primary lg" data-print="${esc(b.code)}">اطبع التذكرة</button></div>
      <p class="muted small t-hint">اطبع التذكرة وادخل على طول في ميعادك.</p>`)).join('');
    res.dataset.n = bookings.length;
  } catch (e) { setMsg(msg, e.message, 'err'); }
}
$('#kForm').addEventListener('submit', e => { e.preventDefault(); search(); });
$('#kRes').addEventListener('click', e => {
  const b = e.target.closest('[data-print]'); if (!b) return;
  const t = b.closest('.ticket'); t.classList.add('is-printing'); document.body.classList.add('printing');
  const done = () => { t.classList.remove('is-printing'); document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done); window.print();
});
(async function () {
  try { settings = (await api('/api/public')).settings; } catch {}
  $('#head').innerHTML = headerHTML(settings); document.title = 'شاشة الاستقبال · ' + settings.siteName;
  $('#kq').focus(); resetIdle();
})();
