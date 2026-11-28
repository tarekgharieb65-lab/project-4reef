'use strict';
/*
 * دوري - موقع حجز الأدوار
 * سيرفر بدون أي مكتبات خارجية. محتاج Node 22.13 أو أحدث.
 * التخزين: SQLite داخل مجلد DATA_DIR.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('@neondatabase/serverless');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const TZ = process.env.TZ_NAME || 'Africa/Cairo';
const pg = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }) : null;
fs.mkdirSync(DATA_DIR, { recursive: true });

function persistent(name, gen) {
  const f = path.join(DATA_DIR, name);
  try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch {}
  const v = gen();
  fs.writeFileSync(f, v, { mode: 0o600 });
  return v;
}
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || persistent('admin-password.txt', () => crypto.randomBytes(6).toString('hex'));
const SECRET = process.env.SESSION_SECRET || persistent('secret.txt', () => crypto.randomBytes(32).toString('hex'));
if (!process.env.ADMIN_PASSWORD) {
  console.log('[تنبيه] ADMIN_PASSWORD مش متحدد. باسورد الأدمن المؤقت: ' + ADMIN_PASSWORD);
  console.log('        الأفضل تحدد ADMIN_PASSWORD في إعدادات الاستضافة.');
}

/* ---------------- database ---------------- */
const db = new DatabaseSync(path.join(DATA_DIR, 'doory.db'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS places(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
  open_from TEXT NOT NULL, open_to TEXT NOT NULL, slot_minutes INTEGER NOT NULL,
  capacity INTEGER NOT NULL, closed_weekdays TEXT NOT NULL DEFAULT '[5]', sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS bookings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  date TEXT NOT NULL, slot_start TEXT NOT NULL, slot_end TEXT NOT NULL,
  seat INTEGER NOT NULL, number INTEGER NOT NULL, code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, phone TEXT NOT NULL, age INTEGER NOT NULL DEFAULT 0, gender TEXT NOT NULL DEFAULT '',
  national_id TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  specialty TEXT NOT NULL DEFAULT '', doctor TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'waiting',
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS doctor_bios(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, bio TEXT NOT NULL,
  created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS uq_seat ON bookings(place_id, date, slot_start, seat) WHERE status != 'cancelled';
CREATE INDEX IF NOT EXISTS ix_phone ON bookings(phone);
CREATE INDEX IF NOT EXISTS ix_date ON bookings(date);
`);
// Add patient fields when upgrading an existing database.
const bookingColumns = new Set(db.prepare('PRAGMA table_info(bookings)').all().map(r => r.name));
for (const [column, definition] of [['national_id', "TEXT NOT NULL DEFAULT ''"], ['address', "TEXT NOT NULL DEFAULT ''"], ['specialty', "TEXT NOT NULL DEFAULT ''"], ['doctor', "TEXT NOT NULL DEFAULT ''"], ['age', 'INTEGER NOT NULL DEFAULT 0'], ['gender', "TEXT NOT NULL DEFAULT ''"]]) {
  if (!bookingColumns.has(column)) db.exec(`ALTER TABLE bookings ADD COLUMN ${column} ${definition}`);
}

const DEFAULTS = { siteName: 'دوري', tagline: 'احجز دورك من بيتك وروح في معادك', bookingOpen: true, daysAhead: 7, notice: '' };
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function getSettings() {
  const out = { ...DEFAULTS };
  if (pg) {
    const rows = (await pg.query('SELECT key,value FROM settings')).rows;
    for (const r of rows) out[r.key] = r.value;
    return out;
  }
  for (const r of db.prepare('SELECT key, value FROM settings').all()) { try { out[r.key] = JSON.parse(r.value); } catch {} }
  return out;
}
function cleanSettings(s) {
  const o = {};
  if ('siteName' in s) { o.siteName = String(s.siteName || '').trim().slice(0, 60); if (!o.siteName) throw new HttpError(400, 'اكتب اسم للموقع'); }
  if ('tagline' in s) o.tagline = String(s.tagline || '').trim().slice(0, 120);
  if ('notice' in s) o.notice = String(s.notice || '').trim().slice(0, 300);
  if ('bookingOpen' in s) o.bookingOpen = !!s.bookingOpen;
  if ('daysAhead' in s) o.daysAhead = Math.min(30, Math.max(1, Math.floor(+s.daysAhead || 7)));
  return o;
}
async function saveSettings(s) {
  if (pg) {
    for (const [key, value] of Object.entries(s)) await pg.query('INSERT INTO settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key,JSON.stringify(value)]);
    return;
  }
  const st = db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const k of Object.keys(s)) st.run(k, JSON.stringify(s[k]));
}
const rowPlace = r => ({ id: r.id, name: r.name, address: r.address, openFrom: r.open_from, openTo: r.open_to, slotMinutes: r.slot_minutes, capacity: r.capacity, closedWeekdays: Array.isArray(r.closed_weekdays) ? r.closed_weekdays : JSON.parse(r.closed_weekdays) });
const listPlaces = async () => (pg ? (await pg.query('SELECT * FROM places ORDER BY sort,id')).rows : db.prepare('SELECT * FROM places ORDER BY sort, rowid').all()).map(rowPlace);
const getPlace = async id => { const r = pg ? (await pg.query('SELECT * FROM places WHERE id=$1', [String(id)])).rows[0] : db.prepare('SELECT * FROM places WHERE id = ?').get(String(id)); return r ? rowPlace(r) : null; };

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function cleanPlace(p) {
  const id = String(p.id || '');
  if (!/^[a-z0-9_]{1,40}$/.test(id)) throw new HttpError(400, 'معرّف المكان غير صالح');
  const name = String(p.name || '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'لازم كل مكان يكون له اسم');
  if (!TIME_RE.test(p.openFrom) || !TIME_RE.test(p.openTo)) throw new HttpError(400, 'مواعيد الشغل غير صحيحة في ' + name);
  if (toMin(p.openTo) <= toMin(p.openFrom)) throw new HttpError(400, 'نهاية الشغل لازم تكون بعد البداية في ' + name);
  const slotMinutes = Math.floor(+p.slotMinutes), capacity = Math.floor(+p.capacity);
  if (!(slotMinutes >= 5 && slotMinutes <= 480)) throw new HttpError(400, 'مدة الميعاد غير صحيحة في ' + name);
  if (!(capacity >= 1 && capacity <= 500)) throw new HttpError(400, 'عدد الأشخاص غير صحيح في ' + name);
  const closed = [...new Set((Array.isArray(p.closedWeekdays) ? p.closedWeekdays : []).map(Number).filter(n => n >= 0 && n <= 6))];
  return { id, name, address: String(p.address || '').trim().slice(0, 200), openFrom: p.openFrom, openTo: p.openTo, slotMinutes, capacity, closedWeekdays: closed };
}
if (!db.prepare('SELECT 1 FROM places LIMIT 1').get()) {
  db.prepare('INSERT INTO places(id, name, address, open_from, open_to, slot_minutes, capacity, closed_weekdays) VALUES(?,?,?,?,?,?,?,?)')
    .run('p_main', 'العيادة الرئيسية', 'غيّر العنوان من لوحة التحكم', '09:00', '17:00', 30, 4, '[5]');
}

async function initPostgres() {
  if (!pg) return;
  const schema = [
    `CREATE TABLE IF NOT EXISTS places (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
      open_from TEXT NOT NULL, open_to TEXT NOT NULL, slot_minutes INTEGER NOT NULL,
      capacity INTEGER NOT NULL, closed_weekdays JSONB NOT NULL DEFAULT '[5]'::jsonb,
      sort INTEGER NOT NULL DEFAULT 0
    )`,
    'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL)',
    `CREATE TABLE IF NOT EXISTS bookings (
      id BIGSERIAL PRIMARY KEY, place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
      date TEXT NOT NULL, slot_start TEXT NOT NULL, slot_end TEXT NOT NULL,
      seat INTEGER NOT NULL, number INTEGER NOT NULL, code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL, phone TEXT NOT NULL, age INTEGER NOT NULL DEFAULT 0,
      gender TEXT NOT NULL DEFAULT '', national_id TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '', specialty TEXT NOT NULL DEFAULT '', doctor TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'waiting', created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS doctor_bios (
      id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, bio TEXT NOT NULL, created_at BIGINT NOT NULL
    )`,
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_seat ON bookings(place_id, date, slot_start, seat) WHERE status != 'cancelled'",
    'CREATE INDEX IF NOT EXISTS ix_phone ON bookings(phone)',
    'CREATE INDEX IF NOT EXISTS ix_date ON bookings(date)'
  ];
  for (const statement of schema) await pg.query(statement);
  const count = await pg.query('SELECT COUNT(*)::int AS c FROM places');
  if (!count.rows[0].c) {
    for (const p of db.prepare('SELECT * FROM places ORDER BY sort, rowid').all()) {
      await pg.query('INSERT INTO places(id,name,address,open_from,open_to,slot_minutes,capacity,closed_weekdays,sort) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT DO NOTHING',
        [p.id,p.name,p.address,p.open_from,p.open_to,p.slot_minutes,p.capacity,p.closed_weekdays,p.sort]);
    }
    for (const s of db.prepare('SELECT key,value FROM settings').all())
      await pg.query('INSERT INTO settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING', [s.key,s.value]);
    for (const d of db.prepare('SELECT name,bio,created_at FROM doctor_bios').all())
      await pg.query('INSERT INTO doctor_bios(name,bio,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [d.name,d.bio,d.created_at]);
    for (const b of db.prepare('SELECT * FROM bookings').all())
      await pg.query(`INSERT INTO bookings(place_id,date,slot_start,slot_end,seat,number,code,name,phone,age,gender,national_id,address,specialty,doctor,status,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT DO NOTHING`,
        [b.place_id,b.date,b.slot_start,b.slot_end,b.seat,b.number,b.code,b.name,b.phone,b.age,b.gender,b.national_id,b.address,b.specialty,b.doctor,b.status,b.created_at]);
  }
}

/* ---------------- time helpers ---------------- */
function toMin(t) { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; }
const pad = n => String(n).padStart(2, '0');
const fromMin = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
function nowParts() {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date()).map(x => [x.type, x.value]));
  return { today: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute };
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(s) { if (!DATE_RE.test(s)) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; }
const weekday = s => new Date(s + 'T00:00:00Z').getUTCDay();
function addDays(s, n) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function slotsFor(p) {
  const out = []; const a = toMin(p.openFrom), b = toMin(p.openTo), st = Math.max(5, p.slotMinutes); let i = 0;
  for (let t = a; t + st <= b; t += st) out.push({ index: i++, start: fromMin(t), end: fromMin(t + st) });
  return out;
}

/* ---------------- bookings ---------------- */
const BK_SELECT = 'SELECT b.*, p.name AS place_name FROM bookings b JOIN places p ON p.id = b.place_id';
const pub = r => ({ code: r.code, number: r.number, placeName: r.place_name, date: r.date, slotStart: r.slot_start, slotEnd: r.slot_end, name: r.name, specialty: r.specialty, doctor: r.doctor, status: r.status });
const adm = r => ({ ...pub(r), age: r.age || null, gender: r.gender || '', id: r.id, placeId: r.place_id, phone: r.phone, nationalId: r.national_id, address: r.address, seat: r.seat, createdAt: r.created_at });
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => Array.from(crypto.randomBytes(5), x => CODE_CHARS[x % CODE_CHARS.length]).join('');

function normPhone(s) {
  let d = String(s || '').replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/\D/g, '');
  if (d.startsWith('0020')) d = '0' + d.slice(4);
  else if (d.startsWith('20') && d.length === 12) d = '0' + d.slice(2);
  return d;
}
async function usedSeats(placeId, date, start) {
  const rows = pg
    ? (await pg.query("SELECT seat FROM bookings WHERE place_id=$1 AND date=$2 AND slot_start=$3 AND status != 'cancelled'", [placeId,date,start])).rows
    : db.prepare("SELECT seat FROM bookings WHERE place_id = ? AND date = ? AND slot_start = ? AND status != 'cancelled'").all(placeId, date, start);
  return new Set(rows.map(r => r.seat));
}
async function availability(place, date, now) {
  const settings = await getSettings();
  const closed = weekday(date) !== undefined && place.closedWeekdays.includes(weekday(date));
  const inRange = date >= now.today && date <= addDays(now.today, settings.daysAhead - 1);
  const slotList = slotsFor(place);
  const usedCounts = new Map();
  if (pg) {
    const counts = (await pg.query("SELECT slot_start, COUNT(*)::int AS used FROM bookings WHERE place_id=$1 AND date=$2 AND status != 'cancelled' GROUP BY slot_start", [place.id,date])).rows;
    for (const row of counts) usedCounts.set(row.slot_start, row.used);
  } else {
    const counts = await Promise.all(slotList.map(async slot => [slot.start, (await usedSeats(place.id,date,slot.start)).size]));
    for (const [start, used] of counts) usedCounts.set(start, used);
  }
  return {
    closed, inRange,
    slots: slotList.map(s => {
      const used = usedCounts.get(s.start) || 0;
      const past = date < now.today || (date === now.today && toMin(s.end) <= now.minutes);
      return { ...s, free: Math.max(0, place.capacity - used), capacity: place.capacity, past };
    })
  };
}
async function book({ placeId, date, slotStart, name, phone, age, gender, nationalId, address, specialty, doctor, manual }) {
  const now = nowParts(), settings = await getSettings();
  const place = await getPlace(placeId);
  if (!place) throw new HttpError(400, 'المكان غير موجود');
  if (!validDate(date)) throw new HttpError(400, 'اليوم غير صحيح');
  name = String(name || '').trim().replace(/\s+/g, ' ');
  phone = normPhone(phone);
  age = age === '' || age == null ? 0 : Math.floor(Number(age));
  gender = String(gender || '').trim();
  nationalId = String(nationalId || '').replace(/\D/g, '');
  address = String(address || '').trim().slice(0, 200);
  specialty = String(specialty || '').trim(); doctor = String(doctor || '').trim();
  if (name.length < 2 || name.length > 60) throw new HttpError(400, 'اكتب اسمك');
  if (phone.length < 10 || phone.length > 15) throw new HttpError(400, 'رقم الموبايل لازم يكون 10 أرقام على الأقل');
  if (!manual && (!(age >= 1 && age <= 120) || !['ذكر', 'أنثى'].includes(gender) || nationalId.length !== 14 || !address || !specialty || !doctor)) throw new HttpError(400, 'اكمل بيانات المريض والعمر والجنس والتخصص والطبيب');
  const doctors = {
    'العظام': ['دكتور كريم ماجد', 'دكتور طارق غريب', 'دكتورة منه محمد يوسف', 'أي دكتور'],
    'مخ وأعصاب': ['دكتورة حور السيد رجب', 'الدكتور إسلام عزت مصطفى', 'الدكتور أيا محمد سعيد', 'أي دكتور'],
    'قلب': ['محمد خالد رضا', 'عبدالله شوكت', 'كارولوس جون رامي', 'أي دكتور'],
    'عيون': ['الدكتور محمد طارق نوح', 'الدكتور نوح محمد عبدربه', 'محمد خيري عبد الحميد', 'أي دكتور']
  };
  if (!manual && (!doctors[specialty] || !doctors[specialty].includes(doctor))) throw new HttpError(400, 'التخصص أو الطبيب غير صحيح');
  const slot = slotsFor(place).find(s => s.start === slotStart);
  if (!slot) throw new HttpError(400, 'الميعاد غير موجود');
  if (!manual) {
    if (!settings.bookingOpen) throw new HttpError(403, 'الحجز واقف حاليًا');
    const av = await availability(place, date, now);
    if (!av.inRange) throw new HttpError(400, 'اليوم ده خارج أيام الحجز');
    if (av.closed) throw new HttpError(400, 'المكان في إجازة اليوم ده');
    if (date === now.today && toMin(slot.end) <= now.minutes) throw new HttpError(400, 'الميعاد ده عدّى. اختار ميعاد تاني');
    const active = pg
      ? Number((await pg.query("SELECT COUNT(*)::int AS c FROM bookings WHERE phone=$1 AND status='waiting' AND date >= $2", [phone,now.today])).rows[0].c)
      : db.prepare("SELECT COUNT(*) AS c FROM bookings WHERE phone = ? AND status = 'waiting' AND date >= ?").get(phone, now.today).c;
    if (active >= 2) throw new HttpError(400, 'الرقم ده عليه حجزين شغالين. ألغي حجز قبل ما تحجز تاني');
  }
  if (pg) {
    const client = await pg.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${place.id}:${date}:${slot.start}`]);
      const seats = await client.query("SELECT seat FROM bookings WHERE place_id=$1 AND date=$2 AND slot_start=$3 AND status != 'cancelled' FOR UPDATE", [place.id,date,slot.start]);
      const used = new Set(seats.rows.map(r => r.seat));
      let seat = 0;
      for (let s = 1; s <= place.capacity; s++) if (!used.has(s)) { seat = s; break; }
      if (!seat) throw new HttpError(409, 'Ø§Ù„Ù…ÙŠØ¹Ø§Ø¯ Ø§ØªÙ…Ù„Ø§. Ø§Ø®ØªØ§Ø± Ù…ÙŠØ¹Ø§Ø¯ ØªØ§Ù†ÙŠ');
      const code = makeCode();
      const inserted = await client.query(`INSERT INTO bookings(place_id,date,slot_start,slot_end,seat,number,code,name,phone,age,gender,national_id,address,specialty,doctor,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [place.id,date,slot.start,slot.end,seat,slot.index*place.capacity+seat,code,name,phone,age,gender,nationalId,address,specialty,doctor,Date.now()]);
      await client.query('COMMIT');
      return { ...inserted.rows[0], place_name: place.name };
    } catch (e) { try { await client.query('ROLLBACK'); } catch {} throw e; }
    finally { client.release(); }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const used = await usedSeats(place.id, date, slot.start);
    let seat = 0;
    for (let s = 1; s <= place.capacity; s++) if (!used.has(s)) { seat = s; break; }
    if (!seat) throw new HttpError(409, 'الميعاد اتملا. اختار ميعاد تاني');
    let code, id;
    for (let i = 0; i < 8; i++) {
      code = makeCode();
      try {
        id = db.prepare('INSERT INTO bookings(place_id, date, slot_start, slot_end, seat, number, code, name, phone, age, gender, national_id, address, specialty, doctor, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(place.id, date, slot.start, slot.end, seat, slot.index * place.capacity + seat, code, name, phone, age, gender, nationalId, address, specialty, doctor, Date.now()).lastInsertRowid;
        break;
      } catch (e) { if (!/UNIQUE.*code/i.test(String(e.message))) throw e; }
    }
    if (!id) throw new HttpError(500, 'حصل خطأ، جرّب تاني');
    db.exec('COMMIT');
    return db.prepare(BK_SELECT + ' WHERE b.id = ?').get(id);
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}

let pgReady;
const ensurePg = () => pgReady ||= initPostgres();

/* ---------------- auth + limits ---------------- */
const b64 = b => Buffer.from(b).toString('base64url');
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function makeToken() { const p = b64(JSON.stringify({ exp: Date.now() + 7 * 864e5 })); return p + '.' + sign(p); }
function checkToken(t) {
  if (!t || !t.includes('.')) return false;
  const [p, s] = t.split('.'); const good = sign(p);
  if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return false;
  try { return JSON.parse(Buffer.from(p, 'base64url').toString()).exp > Date.now(); } catch { return false; }
}
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
const isAdmin = req => checkToken(cookies(req).doory_admin);
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(); const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now); hits.set(key, arr); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 36e5)) hits.delete(k); }, 6e5).unref();
const clientIp = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const sameHash = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

/* ---------------- routes ---------------- */
const routes = [];
const route = (method, pattern, fn, admin = false) => routes.push({ method, re: new RegExp('^' + pattern + '$'), fn, admin });
const q = (url, k) => url.searchParams.get(k) || '';
const normArabic = s => String(s || '').normalize('NFKD').replace(/[\u064B-\u065F\u0670]/g, '').replace(/\u0640/g, '').replace(/[أإآٱ]/g, 'ا').replace(/[ىئ]/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim().toLowerCase();

route('GET', '/api/public', async () => { const now = nowParts(); return { settings: await getSettings(), places: await listPlaces(), today: now.today, nowMinutes: now.minutes }; });
route('GET', '/api/doctors/search', async ({ url }) => {
  const term = normArabic(q(url, 'q').slice(0, 80));
  if (term.length < 2) return { doctors: [] };
  const doctors = pg ? (await pg.query('SELECT id, name, bio FROM doctor_bios ORDER BY name LIMIT 1000')).rows : db.prepare('SELECT id, name, bio FROM doctor_bios ORDER BY name LIMIT 1000').all();
  return { doctors: doctors.filter(d => normArabic(d.name).includes(term)).slice(0, 30) };
});
route('GET', '/api/availability', async ({ url }) => {
  const place = await getPlace(q(url, 'placeId')); const date = q(url, 'date');
  if (!place || !validDate(date)) throw new HttpError(400, 'بيانات غير صحيحة');
  return await availability(place, date, nowParts());
});
route('POST', '/api/book', async ({ body, ip }) => {
  if (limited('book:' + ip, 60, 36e5)) throw new HttpError(429, 'محاولات كتير. جرّب بعد شوية');
  return { booking: pub(await book(body)) };
});
route('POST', '/api/lookup', async ({ body, ip }) => {
  if (limited('lookup:' + ip, 40, 6e5)) throw new HttpError(429, 'محاولات كتير. جرّب بعد شوية');
  const raw = String(body.q || '').trim(); const now = nowParts(); let rows = [];
  if (pg && /^[A-Za-z2-9]{5}$/.test(raw)) rows = (await pg.query(BK_SELECT + " WHERE b.code=$1 AND b.status != 'cancelled'", [raw.toUpperCase()])).rows;
  else if (pg) { const ph = normPhone(raw); if (ph.length >= 10) rows = (await pg.query(BK_SELECT + " WHERE b.phone=$1 AND b.status != 'cancelled' AND b.date >= $2 ORDER BY b.date,b.slot_start", [ph,now.today])).rows; }
  else if (/^[A-Za-z2-9]{5}$/.test(raw)) rows = db.prepare(BK_SELECT + " WHERE b.code = ? AND b.status != 'cancelled'").all(raw.toUpperCase());
  else { const ph = normPhone(raw); if (ph.length >= 10) rows = db.prepare(BK_SELECT + " WHERE b.phone = ? AND b.status != 'cancelled' AND b.date >= ? ORDER BY b.date, b.slot_start").all(ph, now.today); }
  return { bookings: rows.map(pub) };
});
route('POST', '/api/cancel', async ({ body, ip }) => {
  if (limited('cancel:' + ip, 20, 6e5)) throw new HttpError(429, 'محاولات كتير. جرّب بعد شوية');
  const r = pg ? (await pg.query('SELECT * FROM bookings WHERE code=$1', [String(body.code || '').toUpperCase()])).rows[0] : db.prepare('SELECT * FROM bookings WHERE code = ?').get(String(body.code || '').toUpperCase());
  if (!r || r.phone !== normPhone(body.phone)) throw new HttpError(404, 'مش لاقيين الحجز ده');
  if (r.status !== 'waiting') throw new HttpError(400, 'الحجز ده مش ممكن يتلغي');
  if (pg) await pg.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [r.id]);
  else db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(r.id);
  return { ok: true };
});

/* admin */
route('POST', '/api/admin/login', ({ body, ip, res }) => {
  if (limited('login:' + ip, 10, 6e5)) throw new HttpError(429, 'محاولات كتير. جرّب بعد 10 دقايق');
  if (!sameHash(body.password || '', ADMIN_PASSWORD)) throw new HttpError(401, 'الباسورد غلط');
  const secure = /https/.test(String(res.req.headers['x-forwarded-proto'] || '')) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `doory_admin=${makeToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}${secure}`);
  return { ok: true };
});
route('POST', '/api/admin/logout', ({ res }) => { res.setHeader('Set-Cookie', 'doory_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); return { ok: true }; });
route('GET', '/api/admin/me', ({ req }) => ({ admin: isAdmin(req) }));

route('GET', '/api/admin/config', async () => ({ settings: await getSettings(), places: await listPlaces(), today: nowParts().today }), true);
route('GET', '/api/admin/doctors', async () => ({ doctors: pg ? (await pg.query('SELECT id, name, bio FROM doctor_bios ORDER BY name')).rows : db.prepare('SELECT id, name, bio FROM doctor_bios ORDER BY name').all() }), true);
route('POST', '/api/admin/doctors', async ({ body }) => {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  const bio = String(body.bio || '').trim().slice(0, 6000);
  if (name.length < 2 || !bio) throw new HttpError(400, 'اكتب اسم الدكتور والسيرة الذاتية');
  try { const id = pg ? (await pg.query('INSERT INTO doctor_bios(name,bio,created_at) VALUES($1,$2,$3) RETURNING id', [name,bio,Date.now()])).rows[0].id : db.prepare('INSERT INTO doctor_bios(name, bio, created_at) VALUES(?,?,?)').run(name, bio, Date.now()).lastInsertRowid; return { doctor: { id, name, bio } }; }
  catch (e) { if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'فيه سيرة ذاتية مسجلة بالاسم ده'); throw e; }
}, true);
route('DELETE', '/api/admin/doctors/(\\d+)', async ({ match }) => {
  const r = pg ? await pg.query('DELETE FROM doctor_bios WHERE id=$1', [+match[1]]) : db.prepare('DELETE FROM doctor_bios WHERE id = ?').run(+match[1]);
  if (!(pg ? r.rowCount : r.changes)) throw new HttpError(404, 'السيرة الذاتية مش موجودة');
  return { ok: true };
}, true);
route('PUT', '/api/admin/config', async ({ body }) => {
  const settings = cleanSettings(body.settings || {});
  const places = (Array.isArray(body.places) ? body.places : []).map(cleanPlace);
  if (new Set(places.map(p => p.id)).size !== places.length) throw new HttpError(400, 'معرّفات الأماكن مكررة');
  if (pg) {
    const client = await pg.connect();
    try {
      await client.query('BEGIN');
      for (const [key,value] of Object.entries(settings)) await client.query('INSERT INTO settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key,JSON.stringify(value)]);
      const keep = places.map(p => p.id);
      if (keep.length) await client.query('DELETE FROM places WHERE NOT (id = ANY($1::text[]))', [keep]);
      else await client.query('DELETE FROM places');
      for (const [i,p] of places.entries()) await client.query(`INSERT INTO places(id,name,address,open_from,open_to,slot_minutes,capacity,closed_weekdays,sort)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,address=EXCLUDED.address,open_from=EXCLUDED.open_from,open_to=EXCLUDED.open_to,slot_minutes=EXCLUDED.slot_minutes,capacity=EXCLUDED.capacity,closed_weekdays=EXCLUDED.closed_weekdays,sort=EXCLUDED.sort`,
        [p.id,p.name,p.address,p.openFrom,p.openTo,p.slotMinutes,p.capacity,JSON.stringify(p.closedWeekdays),i]);
      await client.query('COMMIT');
    } catch(e) { try { await client.query('ROLLBACK'); } catch {} throw e; }
    finally { client.release(); }
    return { settings: await getSettings(), places: await listPlaces() };
  }
  db.exec('BEGIN');
  try {
    await saveSettings(settings);
    const keep = places.map(p => p.id);
    const existing = db.prepare('SELECT id FROM places').all().map(r => r.id);
    for (const id of existing) if (!keep.includes(id)) db.prepare('DELETE FROM places WHERE id = ?').run(id);
    const up = db.prepare(`INSERT INTO places(id, name, address, open_from, open_to, slot_minutes, capacity, closed_weekdays, sort) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, address=excluded.address, open_from=excluded.open_from, open_to=excluded.open_to, slot_minutes=excluded.slot_minutes, capacity=excluded.capacity, closed_weekdays=excluded.closed_weekdays, sort=excluded.sort`);
    places.forEach((p, i) => up.run(p.id, p.name, p.address, p.openFrom, p.openTo, p.slotMinutes, p.capacity, JSON.stringify(p.closedWeekdays), i));
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
  return { settings: await getSettings(), places: await listPlaces() };
}, true);

async function filterBookings(url) {
  const where = [], args = [];
  const pl = q(url, 'placeId'), dt = q(url, 'date'), st = q(url, 'status'), s = q(url, 'q').trim();
  const bind = value => { args.push(value); return pg ? '$' + args.length : '?'; };
  if (pl) where.push('b.place_id = ' + bind(pl));
  if (dt) where.push('b.date = ' + bind(dt));
  if (st) where.push('b.status = ' + bind(st));
  if (s) {
    const like = '%' + s.replace(/[%_]/g, '') + '%', ph = normPhone(s);
    where.push('(b.name LIKE ' + bind(like) + ' OR b.code = ' + bind(s.toUpperCase()) + (ph.length >= 3 ? ' OR b.phone LIKE ' + bind('%' + ph + '%') : '') + ')');
  }
  const query = BK_SELECT + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY b.date, b.slot_start, b.number LIMIT 3000';
  const rows = pg ? (await pg.query(query.replace(/\browid\b/g, 'id'), args)).rows : db.prepare(query).all(...args);
  return rows.map(adm);
}
route('GET', '/api/admin/bookings', async ({ url }) => ({ bookings: await filterBookings(url) }), true);
route('GET', '/api/admin/export.csv', async ({ url }) => {
  const st = { waiting: 'محجوز', done: 'تمت الخدمة', cancelled: 'ملغي' }, qq = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const rows = await filterBookings(url);
  const csv = '﻿' + ['الدور,الاسم,السن,الجنس,الموبايل,المكان,اليوم,من,إلى,الكود,الحالة', ...rows.map(b => [b.number, qq(b.name), b.age || '', qq(b.gender), qq(b.phone), qq(b.placeName), b.date, b.slotStart, b.slotEnd, b.code, st[b.status]].join(','))].join('\n');
  return { __raw: csv, type: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': 'attachment; filename="bookings.csv"' } };
}, true);
route('POST', '/api/admin/bookings', async ({ body }) => ({ booking: adm(await book({ ...body, manual: true })) }), true);
route('PATCH', '/api/admin/bookings/(\\d+)', async ({ match, body }) => {
  if (!['waiting', 'done', 'cancelled'].includes(body.status)) throw new HttpError(400, 'حالة غير صحيحة');
  const r = pg ? (await pg.query('SELECT * FROM bookings WHERE id=$1', [+match[1]])).rows[0] : db.prepare('SELECT * FROM bookings WHERE id = ?').get(+match[1]);
  if (!r) throw new HttpError(404, 'الحجز مش موجود');
  try { if (pg) await pg.query('UPDATE bookings SET status=$1 WHERE id=$2', [body.status,r.id]); else db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(body.status, r.id); }
  catch (e) { throw new HttpError(409, 'الكرسي ده اتحجز لحد تاني. مينفعش ترجّع الحجز'); }
  return { ok: true };
}, true);
route('DELETE', '/api/admin/bookings/(\\d+)', async ({ match }) => { if (pg) await pg.query('DELETE FROM bookings WHERE id=$1', [+match[1]]); else db.prepare('DELETE FROM bookings WHERE id = ?').run(+match[1]); return { ok: true }; }, true);
route('POST', '/api/admin/cleanup', async () => {
  const r = pg ? await pg.query("DELETE FROM bookings WHERE status != 'waiting' OR date < $1", [nowParts().today]) : db.prepare("DELETE FROM bookings WHERE status != 'waiting' OR date < ?").run(nowParts().today);
  return { deleted: Number(pg ? r.rowCount : r.changes) };
}, true);
route('GET', '/api/admin/overview', async ({ url }) => {
  const place = await getPlace(q(url, 'placeId')); const date = q(url, 'date') || nowParts().today;
  if (!place || !validDate(date)) return { counts: { total: 0, waiting: 0, done: 0, cancelled: 0 }, slots: [], closed: false };
  const rows = pg ? (await pg.query('SELECT status, COUNT(*)::int AS c FROM bookings WHERE place_id=$1 AND date=$2 GROUP BY status', [place.id,date])).rows : db.prepare('SELECT status, COUNT(*) AS c FROM bookings WHERE place_id = ? AND date = ? GROUP BY status').all(place.id, date);
  const c = Object.fromEntries(rows.map(r => [r.status, Number(r.c)]));
  const av = await availability(place, date, nowParts());
  return { counts: { total: (c.waiting || 0) + (c.done || 0) + (c.cancelled || 0), waiting: c.waiting || 0, done: c.done || 0, cancelled: c.cancelled || 0 }, closed: av.closed, slots: av.slots.map(s => ({ start: s.start, end: s.end, used: s.capacity - s.free, capacity: s.capacity })) };
}, true);

/* ---------------- http ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const PAGES = { '/': 'index.html', '/admin': 'admin.html', '/kiosk': 'kiosk.html', '/ticket': 'ticket.html' };
const PUB = path.join(__dirname, 'public');
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 200000) { reject(new HttpError(413, 'الطلب كبير')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { const j = JSON.parse(Buffer.concat(chunks).toString()); resolve(j && typeof j === 'object' ? j : {}); } catch { reject(new HttpError(400, 'بيانات غير صالحة')); } });
    req.on('error', reject);
  });
}
function sendJson(res, status, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(status, { ...SEC, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}
function serveStatic(req, res, pathname) {
  const rel = PAGES[pathname] || pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { ...SEC, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('الصفحة مش موجودة');
  }
  const ext = path.extname(file);
  const cache = ['.html', '.js', '.css'].includes(ext) ? 'no-cache' : 'public, max-age=300';
  res.writeHead(200, { ...SEC, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
  fs.createReadStream(file).pipe(res);
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith('/api/')) {
      await ensurePg();
      const r = routes.find(r => r.method === req.method && r.re.test(pathname));
      if (!r) throw new HttpError(404, 'غير موجود');
      if (r.admin && !isAdmin(req)) throw new HttpError(401, 'سجّل دخول الأول');
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      const out = await r.fn({ req, res, url, body, match: pathname.match(r.re), ip: clientIp(req) });
      if (out && out.__raw !== undefined) {
        res.writeHead(200, { ...SEC, 'Content-Type': out.type, 'Cache-Control': 'no-store', ...(out.headers || {}) }); return res.end(out.__raw);
      }
      return sendJson(res, 200, out);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'غير مسموح');
    serveStatic(req, res, pathname);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) return res.end();
    sendJson(res, e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'حصل خطأ في السيرفر' });
  }
});
server.listen(PORT, '0.0.0.0', () => console.log(`دوري شغال على المنفذ ${PORT}`));
