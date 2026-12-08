// Ordinary (non-prayer) alarms: pure scheduling logic, isolated from the UI
// so it can be unit-tested. Times are the device's local civil time.

export const ALARM_TONES = [
  { id: 'classic-clock', name: 'منبه كلاسيكي', file: 'assets/tones/classic-clock.mp3' },
  { id: 'mechanical-ring', name: 'جرس ساعة ميكانيكي', file: 'assets/tones/mechanical-ring.mp3' },
  { id: 'beep', name: 'صفارة منبه إلكترونية', file: 'assets/tones/beep.mp3' },
  { id: 'electronic', name: 'منبه إلكتروني', file: 'assets/tones/electronic.mp3' },
  { id: 'clock-ringing', name: 'رنين منبه', file: 'assets/tones/clock-ringing.mp3' },
  { id: 'rooster', name: 'صياح ديك الصباح', file: 'assets/tones/rooster.mp3' },
  { id: 'rooster-small', name: 'صياح ديك صغير', file: 'assets/tones/rooster-small.mp3' },
  { id: 'reveille', name: 'بوق الاستيقاظ العسكري', file: 'assets/tones/reveille.mp3' },
  { id: 'tower-bell', name: 'جرس برج', file: 'assets/tones/tower-bell.mp3' },
  { id: 'old-phone', name: 'هاتف قديم', file: 'assets/tones/old-phone.mp3' },
  { id: 'doorbell-classic', name: 'جرس باب كلاسيكي', file: 'assets/tones/doorbell-classic.mp3' },
  { id: 'doorbell-electronic', name: 'جرس باب إلكتروني', file: 'assets/tones/doorbell-electronic.mp3' },
  { id: 'wind-chimes', name: 'أجراس هواء هادئة', file: 'assets/tones/wind-chimes.mp3' },
  { id: 'morning-birds', name: 'تغريد صباحي', file: 'assets/tones/morning-birds.mp3' },
  { id: 'strong-alarm', name: 'إنذار قوي', file: 'assets/tones/strong-alarm.mp3' },
  { id: 'adhan', name: 'الأذان' },
];

// Generated-tone ids from versions <= 1.1.0 migrate to the closest
// bundled file tone so saved alarms keep working.
export const LEGACY_TONE_MAP = {
  calm: 'wind-chimes',
  classic: 'classic-clock',
  electronic: 'electronic',
  bell: 'doorbell-classic',
  repeating: 'beep',
  digital: 'beep',
  siren: 'strong-alarm',
  tower: 'tower-bell',
  urgent: 'strong-alarm',
  rooster: 'rooster',
  shrill: 'beep',
  dual: 'electronic',
  chirp: 'beep',
  sharpbell: 'doorbell-electronic',
  sweep: 'strong-alarm',
  fajrWake: 'morning-birds',
  happyMorning: 'morning-birds',
  wakeUp: 'reveille',
  ringingAlarm: 'clock-ringing',
  morningEnergy: 'reveille',
};

export const WEEKDAYS = [
  { day: 0, name: 'الأحد', short: 'أحد' },
  { day: 1, name: 'الاثنين', short: 'اثنين' },
  { day: 2, name: 'الثلاثاء', short: 'ثلاثاء' },
  { day: 3, name: 'الأربعاء', short: 'أربعاء' },
  { day: 4, name: 'الخميس', short: 'خميس' },
  { day: 5, name: 'الجمعة', short: 'جمعة' },
  { day: 6, name: 'السبت', short: 'سبت' },
];

export function isValidAlarmTime(time) {
  return typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function newAlarmId() {
  return `alarm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function defaultAlarm() {
  return {
    id: newAlarmId(),
    time: '07:00',
    label: '',
    enabled: true,
    repeat: 'once', // once | daily | weekly
    days: [1, 2, 3, 4, 5],
    tone: 'classic-clock',
    snoozeUntil: null,
    lastFiredKey: null,
    createdAt: Date.now(),
  };
}

function occurrenceOn(alarm, baseDate, addDays) {
  const [hour, minute] = alarm.time.split(':').map(Number);
  const d = new Date(baseDate);
  d.setDate(d.getDate() + addDays);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function matchesRepeat(alarm, date) {
  if (alarm.repeat === 'weekly') return alarm.days.includes(date.getDay());
  return true; // once and daily can land on any day
}

// Next future instant this alarm should ring, or null when disabled.
// A pending snooze takes precedence over the regular schedule.
export function nextAlarmOccurrence(alarm, now = new Date()) {
  if (!alarm?.enabled || !isValidAlarmTime(alarm.time)) return null;
  if (alarm.snoozeUntil && alarm.snoozeUntil > now.getTime()) {
    return new Date(alarm.snoozeUntil);
  }
  for (let add = 0; add <= 8; add++) {
    const candidate = occurrenceOn(alarm, now, add);
    if (candidate > now && matchesRepeat(alarm, candidate)) return candidate;
  }
  return null;
}

// If the alarm is due right now (its instant passed within `windowMs` and it
// has not already fired for that instant), returns { at, key, snoozed }.
export function dueAlarmOccurrence(alarm, now = new Date(), windowMs = 5 * 60 * 1000) {
  if (!alarm?.enabled || !isValidAlarmTime(alarm.time)) return null;
  const nowMs = now.getTime();

  if (alarm.snoozeUntil) {
    const key = `${alarm.id}:snooze:${alarm.snoozeUntil}`;
    if (nowMs >= alarm.snoozeUntil && nowMs - alarm.snoozeUntil < windowMs &&
        alarm.lastFiredKey !== key) {
      return { at: new Date(alarm.snoozeUntil), key, snoozed: true };
    }
    if (alarm.snoozeUntil > nowMs) return null; // snooze still pending
  }

  // Check today's and yesterday's instants (yesterday covers a window that
  // crosses midnight, e.g. a 23:59 alarm noticed at 00:01).
  for (const add of [0, -1]) {
    const candidate = occurrenceOn(alarm, now, add);
    if (!matchesRepeat(alarm, candidate)) continue;
    const key = `${alarm.id}:${candidate.toISOString()}`;
    if (alarm.createdAt && candidate.getTime() < alarm.createdAt) continue;
    if (nowMs >= candidate.getTime() && nowMs - candidate.getTime() < windowMs &&
        alarm.lastFiredKey !== key) {
      return { at: candidate, key, snoozed: false };
    }
  }
  return null;
}

export function snoozeTime(now, minutes) {
  const mins = [5, 10].includes(minutes) ? minutes : 5;
  return now.getTime() + mins * 60 * 1000;
}

export function alarmRepeatLabel(alarm) {
  if (alarm.repeat === 'daily') return 'يوميًا';
  if (alarm.repeat === 'weekly') {
    const names = WEEKDAYS.filter((w) => alarm.days.includes(w.day)).map((w) => w.short);
    return names.length ? names.join('، ') : 'أيام مختارة';
  }
  return 'مرة واحدة';
}
