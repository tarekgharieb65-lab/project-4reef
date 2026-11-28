'use strict';
(async function () {
  const params = new URLSearchParams(location.search), code = (params.get('code') || '').trim();
  let settings = { siteName: 'دوري', tagline: '' };
  try { settings = (await api('/api/public')).settings; } catch {}
  $('#head').innerHTML = headerHTML(settings); document.title = 'تذكرة الدور · ' + settings.siteName;
  const out = $('#out');
  if (!code) { out.innerHTML = '<p class="empty">مفيش كود حجز في اللينك.</p>'; return; }
  try {
    const { bookings } = await api('/api/lookup', { method: 'POST', body: { q: code } });
    if (!bookings.length) { out.innerHTML = '<p class="empty">مش لاقيين الحجز ده. يمكن اتلغى.</p>'; return; }
    out.innerHTML = ticketHTML(bookings[0], settings.siteName);
    $('#btnPrint').hidden = false;
    $('#btnPrint').onclick = () => window.print();
    if (params.get('print') === '1') setTimeout(() => window.print(), 500);
  } catch (e) { out.innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
})();
