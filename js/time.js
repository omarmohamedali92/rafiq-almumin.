// Time-zone aware date helpers. Everything prayer-related is anchored to the
// selected city's time zone, not the device's.

const partsFormatters = new Map();

function partsIn(tz, date) {
  let fmt = partsFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    });
    partsFormatters.set(tz, fmt);
  }
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour) % 24, minute: Number(parts.minute), second: Number(parts.second),
  };
}

// 'YYYY-MM-DD' for an instant as seen in tz.
export function dateKeyInTz(tz, date = new Date()) {
  const p = partsIn(tz, date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function parseDateKey(key) {
  const [year, month, day] = key.split('-').map(Number);
  return { year, month, day };
}

export function addDaysToKey(key, days) {
  const { year, month, day } = parseDateKey(key);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return d.toISOString().slice(0, 10);
}

// Milliseconds until the next midnight in tz (for daily rollover timers).
export function msUntilMidnightInTz(tz, now = new Date()) {
  // Binary-search the instant the civil date flips in tz; correct on
  // 23/25-hour DST days too.
  const today = dateKeyInTz(tz, now);
  let lo = now.getTime();
  let hi = lo + 36 * 60 * 60 * 1000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (dateKeyInTz(tz, new Date(mid)) === today) lo = mid;
    else hi = mid;
  }
  return hi - now.getTime() + 250;
}

const timeFormatters = new Map();
export function formatTimeInTz(tz, date) {
  if (!Number.isFinite(date?.getTime())) return '--:--';
  let fmt = timeFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('ar-SA-u-nu-latn', {
      timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true,
    });
    timeFormatters.set(tz, fmt);
  }
  return fmt.format(date);
}

// 'HH:MM' (24h, as stored for alarms) -> 12-hour display with ص/م,
// matching how prayer times are shown: '08:53' -> '8:53 ص'.
export function formatClockTime(hhmm) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!match) return String(hhmm || '');
  const hour = Number(match[1]) % 24;
  const suffix = hour < 12 ? 'ص' : 'م';
  const hour12 = hour % 12 || 12;
  return `${hour12}:${match[2]} ${suffix}`;
}

export function formatGregorianAr(tz, date = new Date()) {
  return new Intl.DateTimeFormat('ar-SA-u-nu-latn', {
    timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(date);
}

// Hijri date via the Umm al-Qura calendar built into Intl (islamic-umalqura).
// offsetDays lets the user align with a local moon-sighting announcement.
export function hijriParts(tz, date = new Date(), offsetDays = 0) {
  // Weekday belongs to the actual day; the offset shifts only the Hijri
  // civil date (shifting the instant double-jumps across DST changes).
  const weekday = new Intl.DateTimeFormat('ar-SA-u-nu-latn', {
    timeZone: tz, weekday: 'long',
  }).format(date);
  const shiftedKey = addDaysToKey(dateKeyInTz(tz, date), offsetDays);
  const { year, month, day } = parseDateKey(shiftedKey);
  const shifted = new Date(Date.UTC(year, month - 1, day, 12));
  const fmt = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-latn', {
    timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
  });
  const parts = {};
  for (const p of fmt.formatToParts(shifted)) parts[p.type] = p.value;
  return {
    weekday,
    day: Number(parts.day),
    month: parts.month,
    year: Number(String(parts.year).replace(/[^\d]/g, '')),
    text: `${parts.day} ${parts.month} ${parts.year}هـ`,
  };
}

export function formatCountdown(ms) {
  if (ms < 0) ms = 0;
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function formatCountdownAr(ms) {
  const totalMinutes = Math.ceil(ms / 60000);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0 && m > 0) return `بعد ${h} ساعة و${m} دقيقة`;
  if (h > 0) return `بعد ${h} ساعة`;
  if (m > 1) return `بعد ${m} دقيقة`;
  if (m === 1) return 'بعد دقيقة';
  return 'الآن';
}
