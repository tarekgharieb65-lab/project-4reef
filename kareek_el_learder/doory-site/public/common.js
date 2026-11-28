'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const parseYmd = s => { const [a, b, c] = s.split('-').map(Number); return new Date(a, b - 1, c); };
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const fmtT = t => { const m = toMin(t); let h = Math.floor(m / 60); const mm = m % 60; const s = h >= 12 ? 'م' : 'ص'; h = h % 12 || 12; return h + ':' + pad(mm) + ' ' + s; };
const fmtD = (s, o) => parseYmd(s).toLocaleDateString('ar-EG-u-nu-latn', o || { weekday: 'long', day: 'numeric', month: 'long' });
const STATUS = { waiting: 'محجوز', done: 'تمت الخدمة', cancelled: 'ملغي' };
const WD = [[6, 'السبت'], [0, 'الأحد'], [1, 'الاتنين'], [2, 'التلات'], [3, 'الأربع'], [4, 'الخميس'], [5, 'الجمعة']];

async function api(url, { method = 'GET', body } = {}) {
  let r;
  try {
    r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch (e) { throw Object.assign(new Error('مفيش اتصال بالنت. جرّب تاني.'), { status: 0 }); }
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(j.error || 'حصل خطأ. جرّب تاني.'), { status: r.status });
  return j;
}

let toastT;
function toast(t) { const el = $('#toast'); if (!el) return; el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 3500); }
function setMsg(el, t, kind) { el.textContent = t || ''; el.className = 'msg' + (kind ? ' ' + kind : ''); }
function lsGet(k, d = '') { try { return localStorage.getItem(k) || d; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
function armed(btn, label, fn) {
  if (btn.dataset.armed) { fn(); return; }
  btn.dataset.armed = '1'; const old = btn.textContent; btn.textContent = label;
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = old; } }, 3200);
}

function ticketHTML(r, siteName, actions = '') {
  return `<article class="ticket"><div class="t-stub"><span class="lbl">رقم دورك</span><span class="t-num">${esc(r.number)}</span><span class="pill ${esc(r.status)}">${STATUS[r.status] || ''}</span></div>
  <div class="t-body"><div><p class="muted small">${esc(siteName)}</p><h3>${esc(r.placeName)}</h3></div>
  <dl class="t-meta"><div><dt>اليوم</dt><dd>${esc(fmtD(r.date))}</dd></div>
  <div><dt>الميعاد</dt><dd>من ${esc(fmtT(r.slotStart))} إلى ${esc(fmtT(r.slotEnd))}</dd></div>
  <div><dt>الاسم</dt><dd>${esc(r.name)}</dd></div>
  ${r.specialty ? `<div><dt>التخصص</dt><dd>${esc(r.specialty)}</dd></div>` : ''}
  ${r.doctor ? `<div><dt>اسم الطبيب</dt><dd>${esc(r.doctor)}</dd></div>` : ''}
  <div><dt>كود الحجز</dt><dd><span class="mono">${esc(r.code)}</span></dd></div></dl>
  ${actions}</div></article>`;
}

const LOGO = '<img src="health.svg" alt="Health Logo" width="200" height="200" />';
function headerHTML(settings, extra = '') {
  const dark = document.documentElement.dataset.theme === 'dark';
  const themeLabel = dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
  return `<header class="top"><a class="brand" href="/">${LOGO}<div><h1>${esc(settings.siteName)}</h1><p>${esc(settings.tagline || '')}</p></div></a><div class="site-tools"><button class="theme-toggle" type="button" data-theme-toggle aria-label="${themeLabel}" title="${themeLabel}" aria-pressed="${dark}"><span class="theme-toggle__track"><svg class="theme-icon theme-icon--sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg><svg class="theme-icon theme-icon--moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.2 15.3A8.5 8.5 0 0 1 8.7 3.8 8.5 8.5 0 1 0 20.2 15.3Z"/></svg><span class="theme-toggle__thumb"></span></span></button>${extra}</div></header>`;
}

function initSiteTools() {
  const root = document.documentElement;
  const setTheme = t => {
    root.dataset.theme = t; lsSet('doory.theme', t);
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      const dark = t === 'dark';
      button.setAttribute('aria-label', dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن');
      button.title = dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
      button.setAttribute('aria-pressed', String(dark));
    });
  };
  setTheme(lsGet('doory.theme', 'light'));
  document.addEventListener('click', e => {
    if (e.target.closest('[data-theme-toggle]')) setTheme(root.dataset.theme === 'dark' ? 'light' : 'dark');
  });
  root.lang = 'ar'; root.dir = 'rtl';
}
initSiteTools();
