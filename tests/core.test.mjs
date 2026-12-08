import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

import { createPrayerEngine, qiblaBearingFormula, METHODS } from '../js/prayer.js';
import { dateKeyInTz, addDaysToKey, hijriParts, msUntilMidnightInTz } from '../js/time.js';
import {
  defaultState, migrate, Store, CITIES, COUNTRIES, nearestCity,
  suggestedMethodForCountry, isValidTimeZone, SCHEMA_VERSION,
} from '../js/store.js';
import {
  nextAlarmOccurrence, dueAlarmOccurrence, snoozeTime, defaultAlarm,
} from '../js/alarms.js';
import {
  increment, decrement, categoryProgress, normalizeArabic, searchAdhkar,
} from '../js/adhkar.js';
import { TONE_FILES } from '../js/tones.js';
import {
  citySourceDescription, compassHeadingFromEvent, geolocationErrorMessage,
  headingDifference, resolveCurrentPlace, smoothHeading,
} from '../js/location.js';
import { ALARM_TONES } from '../js/alarms.js';
import {
  markRead, readOnDate, khatmahProgress, globalIndex, fromGlobalIndex, ayahAudioUrl,
} from '../js/quran.js';

// The vendored UMD bundle sets a global; load it the way the browser does
// (package.json type=module would otherwise make Node treat it as ESM).
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
vm.runInThisContext(
  readFileSync(new URL('../vendor/adhan.umd.min.js', import.meta.url), 'utf8'),
);
const adhan = globalThis.adhan;
const engine = createPrayerEngine(adhan);

const riyadhSettings = () => defaultState().settings;

test('prayer times for Riyadh are ordered and plausible (Umm al-Qura)', () => {
  const times = engine.timesForDate(riyadhSettings(), '2026-12-09');
  const order = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
  for (let i = 1; i < order.length; i++) {
    assert.ok(times[order[i]] > times[order[i - 1]], `${order[i]} after ${order[i - 1]}`);
  }
  // Fajr in Riyadh in December is around 05:00 local (UTC+3).
  const fajrHourUtc = times.fajr.getUTCHours();
  assert.equal(fajrHourUtc, 2);
  // Umm al-Qura Isha = Maghrib + 90 minutes.
  assert.equal((times.isha - times.maghrib) / 60000, 90);
});

test('adjustments and Hanafi Asr shift times as expected', () => {
  const base = riyadhSettings();
  const adjusted = structuredClone(base);
  adjusted.adjustments.fajr = 5;
  adjusted.madhab = 'hanafi';
  const a = engine.timesForDate(base, '2026-12-09');
  const b = engine.timesForDate(adjusted, '2026-12-09');
  assert.equal((b.fajr - a.fajr) / 60000, 5);
  assert.ok(b.asr > a.asr, 'Hanafi Asr is later');
});

test('next prayer excludes sunrise and rolls to tomorrow Fajr after Isha', () => {
  const settings = riyadhSettings();
  const times = engine.timesForDate(settings, '2026-12-09');
  // Just after Fajr, before sunrise: next must be Dhuhr, not sunrise.
  const afterFajr = new Date(times.fajr.getTime() + 60000);
  assert.equal(engine.nextPrayer(settings, '2026-12-09', afterFajr).id, 'dhuhr');
  // After Isha: tomorrow's Fajr.
  const afterIsha = new Date(times.isha.getTime() + 60000);
  const next = engine.nextPrayer(settings, '2026-12-09', afterIsha);
  assert.equal(next.id, 'fajr');
  assert.equal(next.dateKey, '2026-12-10');
});

test('qibla bearing matches independent formula', () => {
  for (const [lat, lon] of [[24.7136, 46.6753], [30.0444, 31.2357], [51.5074, -0.1278], [-33.8688, 151.2093]]) {
    const a = engine.qiblaBearing(lat, lon);
    const b = qiblaBearingFormula(lat, lon);
    assert.ok(Math.abs(a - b) < 1.5, `${lat},${lon}: ${a} vs ${b}`);
  }
  // Makkah itself: bearing is degenerate but must be a finite number.
  assert.ok(Number.isFinite(engine.qiblaBearing(21.4225, 39.8262)));
});

test('qibla bearings for known cities match the independent formula', () => {
  const known = [
    ['Riyadh', 24.7136, 46.6753, 243.80],
    ['Cairo', 30.0444, 31.2357, 136.14],
    ['Jeddah', 21.4858, 39.1925, 96.01],
    ['Dubai', 25.2048, 55.2708, 258.23],
    ['London', 51.5074, -0.1278, 118.99],
  ];
  for (const [name, lat, lon, expected] of known) {
    assert.ok(Math.abs(engine.qiblaBearing(lat, lon) - expected) < 0.05, name);
    assert.ok(Math.abs(qiblaBearingFormula(lat, lon) - expected) < 0.05, name);
  }
});

test('compass heading handles iOS, Android absolute, screen rotation, smoothing', () => {
  // iOS webkitCompassHeading is already clockwise from north.
  assert.ok(Math.abs(compassHeadingFromEvent({ webkitCompassHeading: 243.8 }, 0) - 243.8) < 1e-9);
  // Android absolute alpha runs counter-clockwise from north.
  assert.ok(Math.abs(compassHeadingFromEvent({ absolute: true, alpha: 116.2 }, 0) - 243.8) < 1e-9);
  // Non-absolute alpha has an arbitrary origin and must be ignored.
  assert.equal(compassHeadingFromEvent({ absolute: false, alpha: 116.2 }, 0), null);
  assert.equal(compassHeadingFromEvent({}, 0), null);
  // Landscape screen orientations compensate the visible top of screen.
  assert.equal(compassHeadingFromEvent({ webkitCompassHeading: 10 }, 90), 100);
  assert.equal(compassHeadingFromEvent({ webkitCompassHeading: 10 }, 270), 280);
  // Smoothing crosses 0/360 the short way and diff signs mean right/left.
  assert.ok(Math.abs(smoothHeading(359, 1, 0.5) - 0) < 1e-9);
  assert.equal(headingDifference(10, 350), 20);
  assert.equal(headingDifference(350, 10), -20);
});

test('current place resolution uses actual coordinates and labels its source', async () => {
  const geolocation = {
    getCurrentPosition: (resolve) => resolve({
      coords: { latitude: 30.04442, longitude: 31.23571, accuracy: 12 },
    }),
  };
  const resolved = await resolveCurrentPlace({
    geolocation,
    fallbackTz: 'Asia/Riyadh',
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ city: 'القاهرة', countryName: 'مصر', countryCode: 'EG' }),
    }),
  });
  assert.equal(resolved.source, 'geolocation');
  assert.equal(resolved.city.lat, 30.0444);
  assert.equal(resolved.city.lon, 31.2357);
  assert.equal(resolved.method, 'Egyptian');
  assert.match(citySourceDescription({ ...resolved.city, source: resolved.source }).text,
    /موقعك الحالي/);

  // Reverse-geocode failure keeps the real coordinates; only the name is
  // the nearest known city, and the source text says so.
  const fallback = await resolveCurrentPlace({
    geolocation,
    fallbackTz: 'Asia/Riyadh',
    fetchFn: async () => { throw new Error('offline'); },
  });
  assert.equal(fallback.source, 'geolocation-nearest');
  assert.equal(fallback.city.lat, 30.0444);
  assert.match(citySourceDescription({ ...fallback.city, source: fallback.source }).text,
    /أقرب مدينة معروفة/);

  // A saved/default city is explicitly not presented as the current place.
  const saved = citySourceDescription({ ...defaultState().settings.city });
  assert.equal(saved.isCurrentLocation, false);
  assert.match(saved.text, /مدينة محفوظة/);
  assert.match(saved.text, /استخدم موقعي الحالي/);
  assert.match(geolocationErrorMessage({ code: 1 }), /رفض إذن الموقع/);
  assert.match(geolocationErrorMessage({ code: 3 }), /مهلة تحديد الموقع/);
});

test('month table covers every day', () => {
  const rows = engine.monthTable(riyadhSettings(), 2026, 2);
  assert.equal(rows.length, 28);
  assert.equal(rows[0].dateKey, '2026-02-01');
});

test('date keys respect city time zone', () => {
  const instant = new Date('2026-12-08T22:30:00Z');
  assert.equal(dateKeyInTz('Asia/Riyadh', instant), '2026-12-09');
  assert.equal(dateKeyInTz('America/New_York', instant), '2026-12-08');
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  const ms = msUntilMidnightInTz('Asia/Riyadh', new Date('2026-12-08T20:59:00Z'));
  assert.ok(ms > 0 && ms < 2 * 60 * 1000 + 1000);
});

test('hijri conversion produces a sane Umm al-Qura date', () => {
  const h = hijriParts('Asia/Riyadh', new Date('2026-12-08T12:00:00Z'));
  assert.ok(h.day >= 1 && h.day <= 30);
  assert.ok(h.year >= 1447 && h.year <= 1449);
  const shifted = hijriParts('Asia/Riyadh', new Date('2026-12-08T12:00:00Z'), 1);
  assert.notEqual(shifted.text, h.text);
});

test('store migration preserves user data and fills defaults', () => {
  const old = { version: 0, settings: { theme: 'dark', city: { name: 'جدة', lat: 21.4858, lon: 39.1925, tz: 'Asia/Riyadh' } } };
  const migrated = migrate(old);
  assert.equal(migrated.version, SCHEMA_VERSION);
  assert.equal(migrated.settings.theme, 'dark');
  assert.equal(migrated.settings.city.name, 'جدة');
  assert.equal(migrated.settings.method, 'UmmAlQura');
  assert.deepEqual(migrated.adhkar.favorites, []);
});

test('store sanitizes invalid values', () => {
  const bad = defaultState();
  bad.settings.city = { name: 'x', lat: 999, lon: 0, tz: 'Not/AZone' };
  bad.settings.method = 'Nope';
  bad.settings.adjustments.fajr = 500;
  const clean = migrate(bad);
  assert.equal(clean.settings.city.name, 'الرياض');
  assert.equal(clean.settings.method, 'UmmAlQura');
  assert.equal(clean.settings.adjustments.fajr, 30);
});

test('export/import round-trip and validation', () => {
  const memory = new Map();
  const storage = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
  };
  const store = new Store(storage);
  store.update((s) => { s.tasbih.total = 123; });
  const exported = store.exportJSON();
  const store2 = new Store(storage);
  store2.importJSON(exported);
  assert.equal(store2.state.tasbih.total, 123);
  assert.throws(() => store2.importJSON('not json'), /JSON/);
  assert.throws(() => store2.importJSON('{"hello":1}'), /صالحة/);
  assert.throws(
    () => store2.importJSON(JSON.stringify({ state: { version: 99, settings: {} } })),
    /أحدث/,
  );
});

test('adhkar counters cap at repeat, undo works, daily reset works', async () => {
  const data = JSON.parse(await readFile(new URL('../data/adhkar.json', import.meta.url), 'utf8'));
  const morning = data.categories.find((c) => c.id === 'morning');
  assert.ok(morning.items.length > 0);
  const state = defaultState();
  const item = morning.items[0];
  for (let i = 0; i < item.repeat + 3; i++) increment(state, 'morning', item, '2026-12-09');
  assert.equal(categoryProgress(state, morning, '2026-12-09').done, item.repeat);
  decrement(state, 'morning', item, '2026-12-09');
  assert.equal(categoryProgress(state, morning, '2026-12-09').done, item.repeat - 1);
  // Next day: morning progress resets.
  assert.equal(categoryProgress(state, morning, '2026-12-10').done, 0);
  // Search is diacritic-insensitive.
  assert.ok(normalizeArabic('سُبْحَانَ ٱللَّهِ').includes('سبحان'));
  assert.ok(searchAdhkar(data, 'سبحان الله').length > 0);
});

test('adhkar data integrity: ids unique, repeats positive, references present', async () => {
  const data = JSON.parse(await readFile(new URL('../data/adhkar.json', import.meta.url), 'utf8'));
  const ids = new Set();
  for (const cat of data.categories) {
    assert.ok(cat.items.length > 0, cat.id);
    for (const item of cat.items) {
      assert.ok(!ids.has(item.id), `duplicate ${item.id}`);
      ids.add(item.id);
      assert.ok(item.text.trim().length > 0);
      assert.ok(Number.isInteger(item.repeat) && item.repeat >= 1);
      assert.ok(typeof item.reference === 'string' && item.reference.length > 0, item.id);
    }
  }
  for (const required of ['morning', 'evening', 'after-prayer', 'sleep', 'waking', 'travel', 'home', 'duas']) {
    assert.ok(data.categories.some((c) => c.id === required), required);
  }
});

test('morning/evening user list: 24 items, wording variants, repeats, references', async () => {
  const data = JSON.parse(await readFile(new URL('../data/adhkar.json', import.meta.url), 'utf8'));
  const morning = data.categories.find((c) => c.id === 'morning');
  const evening = data.categories.find((c) => c.id === 'evening');
  assert.equal(morning.items.length, 24);
  assert.equal(evening.items.length, 24);
  const expectedRepeats = [1, 1, 1, 1, ...Array(18).fill(3), 1, 1];
  assert.deepEqual(morning.items.map((i) => i.repeat), expectedRepeats);
  assert.deepEqual(evening.items.map((i) => i.repeat), expectedRepeats);
  // New ids, so old counters/favorites do not mix with the replaced list.
  assert.ok(morning.items.every((i) => i.id.startsWith('morning-user-')));
  assert.ok(evening.items.every((i) => i.id.startsWith('evening-user-')));
  // Morning/evening wording differences (item 8 is index 7).
  assert.ok(morning.items[7].text.includes('أَصْبَحْنَا وَأَصْبَحَ'));
  assert.ok(morning.items[7].text.includes('النُّشُور'));
  assert.ok(!morning.items[7].text.includes('أَمْسَيْنَا'));
  assert.ok(evening.items[7].text.includes('أَمْسَيْنَا وَأَمْسَى'));
  assert.ok(evening.items[7].text.includes('الْمَصِير'));
  assert.ok(!evening.items[7].text.includes('النُّشُور'));
  assert.ok(morning.items[8].text.startsWith('أَصْبَحْنَا عَلَى فِطْرَةِ'));
  assert.ok(evening.items[8].text.startsWith('أَمْسَيْنَا عَلَى فِطْرَةِ'));
  assert.ok(morning.items[9].text.includes('إِنِّي أَصْبَحْتُ'));
  assert.ok(evening.items[9].text.includes('إِنِّي أَمْسَيْتُ'));
  assert.ok(morning.items[10].text.includes('مَا أَصْبَحَ بِي'));
  assert.ok(evening.items[10].text.includes('مَا أَمْسَى بِي'));
  // Corrected transcription errors stay corrected.
  const allText = [...morning.items, ...evening.items].map((i) => i.text).join(' ');
  for (const bad of ['الذَّينَ', 'يُخْرِجَهُمْ', 'وَبِحَمْد عَدَدَ', 'بِكَمِنْ', '(ثلاثاً)', 'أمسينا)']) {
    assert.ok(!allText.includes(bad), `uncorrected: ${bad}`);
  }
  assert.ok(allText.includes('وَبِحَمْدِهِ عَدَدَ خَلْقِهِ'));
  assert.ok(allText.includes('بِكَ مِنْ غَلَبَةِ الدَّيْنِ'));
  // Every item keeps a reference; Quran items name surah and ayahs.
  for (const item of [...morning.items, ...evening.items]) {
    assert.ok(typeof item.reference === 'string' && item.reference.length > 0, item.id);
  }
  assert.ok(morning.items[0].reference.includes('الفاتحة'));
  assert.ok(morning.items[2].reference.includes('255-257'));
  assert.ok(morning.items[3].reference.includes('284-286'));
  assert.ok(morning.items[23].reference.includes('الصافات'));
});

test('adhkar listening feature is fully removed', async () => {
  const data = JSON.parse(await readFile(new URL('../data/adhkar.json', import.meta.url), 'utf8'));
  const items = data.categories.flatMap((c) => c.items);
  assert.equal(items.length, 86);
  assert.ok(items.every((item) => !('audio' in item)), 'no audio field on any dhikr');
  for (const gone of [
    '../js/speech.js', '../assets/adhkar-audio',
    '../data/adhkar-audio-sources.json', '../tools/build-adhkar-audio.mjs',
  ]) {
    assert.equal(existsSync(new URL(gone, import.meta.url)), false, gone);
  }
  const [adhkarView, sw, readme, more, app, css] = await Promise.all([
    readFile(new URL('../js/views/adhkar.js', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
    readFile(new URL('../README.md', import.meta.url), 'utf8'),
    readFile(new URL('../js/views/more.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../css/app.css', import.meta.url), 'utf8'),
  ]);
  for (const banned of ['استماع', 'تشغيل الكل', 'speech', 'listenFor', 'speaking', 'registerAudioSource']) {
    assert.ok(!adhkarView.includes(banned), `adhkar view: ${banned}`);
  }
  for (const [name, text] of [['sw', sw], ['readme', readme], ['more', more], ['app', app], ['css', css]]) {
    assert.ok(!text.includes('adhkar-audio'), name);
    assert.ok(!text.includes('speech.js'), name);
    assert.ok(!text.includes('speechSynthesis'), name);
  }
  assert.ok(!css.includes('.speaking'));
  // Counters/favorites/share stay; adhan, tones, recitation and the global
  // stop-all-audio button stay.
  assert.ok(adhkarView.includes('counterBtn'));
  assert.ok(adhkarView.includes('أضف للمفضلة'));
  assert.ok(adhkarView.includes('shareOrCopy'));
  assert.ok(sw.includes('./assets/adhan.mp3'));
  assert.ok(sw.includes('./assets/tones/'));
  assert.ok(app.includes('stopAllAudio'));
});

test('quran metadata and wird accounting never double-counts', async () => {
  const meta = JSON.parse(await readFile(new URL('../data/quran-meta.json', import.meta.url), 'utf8'));
  assert.equal(meta.surahs.length, 114);
  let offset = 0;
  for (const s of meta.surahs) { s.offset = offset; offset += s.ayahs; }
  meta.totalAyahs = offset;
  assert.equal(offset, 6236);
  assert.equal(globalIndex(meta, 1, 1), 0);
  assert.deepEqual(fromGlobalIndex(meta, 6235), { surah: 114, ayah: 6 });
  assert.deepEqual(fromGlobalIndex(meta, globalIndex(meta, 2, 255)), { surah: 2, ayah: 255 });

  const state = defaultState();
  assert.equal(markRead(state, 10, '2026-12-09'), true);
  assert.equal(markRead(state, 10, '2026-12-09'), false); // no double count
  assert.equal(readOnDate(state, '2026-12-09'), 1);
  state.quran.khatmah = { startDate: '2026-12-09', days: 30 };
  const progress = khatmahProgress(state, 6236);
  assert.equal(progress.done, 1);
  assert.equal(progress.perDay, Math.ceil(6236 / 30));
});

test('audio URL pattern', () => {
  assert.equal(
    ayahAudioUrl('Alafasy_128kbps', 2, 255),
    'https://everyayah.com/data/Alafasy_128kbps/002255.mp3',
  );
  assert.equal(
    ayahAudioUrl('Fares_Abbad_64kbps', 1, 1),
    'https://everyayah.com/data/Fares_Abbad_64kbps/001001.mp3',
  );
});


test('city list covers many countries with valid zones and methods', () => {
  assert.ok(COUNTRIES.length >= 30, `${COUNTRIES.length} countries`);
  assert.ok(CITIES.length >= 100, `${CITIES.length} cities`);
  const required = ['SA','EG','AE','KW','QA','BH','OM','JO','PS','LB','SY','IQ','YE',
    'SD','LY','TN','DZ','MA','MR','TR','MY','ID','PK','IN','BD','GB','FR','DE',
    'ES','IT','NL','SE','CA','US','AU'];
  for (const code of required) {
    assert.ok(COUNTRIES.some((c) => c.code === code), `missing ${code}`);
    assert.ok(suggestedMethodForCountry(code), `no method for ${code}`);
  }
  const methodIds = new Set(METHODS.map((m) => m.id));
  const ids = new Set();
  for (const c of CITIES) {
    assert.ok(!ids.has(c.id), `duplicate city ${c.id}`);
    ids.add(c.id);
    assert.ok(c.country && c.countryCode.length === 2, c.id);
    assert.ok(c.lat >= -90 && c.lat <= 90 && c.lon >= -180 && c.lon <= 180, c.id);
    assert.ok(isValidTimeZone(c.tz), `${c.id} tz ${c.tz}`);
    assert.ok(methodIds.has(c.method), `${c.id} method ${c.method}`);
  }
  // Egypt has several cities, not only the capital.
  assert.ok(CITIES.filter((c) => c.countryCode === 'EG').length >= 8);
  assert.equal(CITIES.find((c) => c.id === 'cairo').method, 'Egyptian');
});

test('nearestCity finds the closest known city', () => {
  assert.equal(nearestCity(30.1, 31.3).id, 'cairo');
  assert.equal(nearestCity(51.5, -0.12).id, 'london');
  assert.equal(nearestCity(24.7, 46.7).id, 'riyadh');
  assert.ok(nearestCity(30.0444, 31.2357).distanceKm < 1);
});

test('alert settings migrate from legacy inAppAlert without losing the choice', () => {
  const off = migrate({ version: 1, settings: { inAppAlert: false } });
  assert.equal(off.version, SCHEMA_VERSION);
  assert.equal(off.settings.alerts.enabled, false);
  assert.equal(off.settings.inAppAlert, false);
  assert.deepEqual(off.alarms, []);
  const on = migrate({ version: 1, settings: { inAppAlert: true } });
  assert.equal(on.settings.alerts.enabled, true);
  const bad = defaultState();
  bad.settings.alerts.minutesBefore = 7;
  bad.settings.alerts.prayers.fajr = 'yes';
  const clean = migrate(bad);
  assert.equal(clean.settings.alerts.minutesBefore, 0);
  assert.equal(clean.settings.alerts.prayers.fajr, true);
  // Old saved city without country fields is backfilled.
  const oldCity = migrate({ version: 1, settings: { city: { name: 'جدة', lat: 21.4858, lon: 39.1925, tz: 'Asia/Riyadh' } } });
  assert.equal(oldCity.settings.city.country, 'السعودية');
});

test('ordinary alarm next occurrence, repeat days and snooze', () => {
  const base = { ...defaultAlarm(), id: 'a1', time: '07:00', repeat: 'daily' };
  const before = new Date(2026, 11, 9, 6, 0); // Wed 2026-12-09 06:00 local
  assert.equal(nextAlarmOccurrence(base, before).getDate(), 9);
  const after = new Date(2026, 11, 9, 8, 0);
  assert.equal(nextAlarmOccurrence(base, after).getDate(), 10);
  assert.equal(nextAlarmOccurrence({ ...base, enabled: false }, before), null);
  // Weekly: Fridays only (day 5); from Wednesday the next is Friday 11th.
  const weekly = { ...base, repeat: 'weekly', days: [5] };
  const nextWeekly = nextAlarmOccurrence(weekly, before);
  assert.equal(nextWeekly.getDay(), 5);
  assert.equal(nextWeekly.getDate(), 11);
  // Snooze takes precedence.
  const snoozed = { ...base, snoozeUntil: snoozeTime(before, 10) };
  assert.equal(nextAlarmOccurrence(snoozed, before).getTime(), before.getTime() + 600000);
  assert.equal(snoozeTime(before, 7), before.getTime() + 300000); // invalid -> 5
});

test('ordinary alarm due detection dedupes and respects repeat days', () => {
  const alarm = { ...defaultAlarm(), id: 'a2', time: '07:00', repeat: 'daily' };
  const dueAt = new Date(2026, 11, 9, 7, 1);
  const due = dueAlarmOccurrence(alarm, dueAt);
  assert.ok(due && !due.snoozed);
  assert.equal(dueAlarmOccurrence({ ...alarm, lastFiredKey: due.key }, dueAt), null);
  assert.equal(dueAlarmOccurrence(alarm, new Date(2026, 11, 9, 6, 59)), null);
  assert.equal(dueAlarmOccurrence(alarm, new Date(2026, 11, 9, 7, 30)), null); // window passed
  const fridays = { ...alarm, repeat: 'weekly', days: [5] };
  assert.equal(dueAlarmOccurrence(fridays, dueAt), null); // Wednesday
  const snoozeDue = dueAlarmOccurrence(
    { ...alarm, snoozeUntil: new Date(2026, 11, 9, 7, 5).getTime() },
    new Date(2026, 11, 9, 7, 6),
  );
  assert.ok(snoozeDue?.snoozed);
});

test('alarms survive export/import and are sanitized', () => {
  const memory = new Map();
  const storage = {
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
  };
  const store = new Store(storage);
  store.update((s) => {
    s.alarms = [
      { ...defaultAlarm(), id: 'x1', time: '06:30', label: 'فجر', tone: 'bell' },
      { id: 'bad', time: '99:99' },
      { ...defaultAlarm(), id: 'x2', time: '21:15', tone: 'nope', days: [0, 9, 5] },
    ];
  });
  const restored = new Store(storage);
  restored.importJSON(store.exportJSON());
  assert.equal(restored.state.alarms.length, 2);
  assert.equal(restored.state.alarms[0].label, 'فجر');
  assert.equal(restored.state.alarms[1].tone, 'classic-clock');
  assert.deepEqual(restored.state.alarms[1].days, [0, 5]);
});

test('15 bundled file alarm tones exist, documented, and legacy tones migrate', async () => {
  const fileTones = ALARM_TONES.filter((t) => t.id !== 'adhan');
  assert.equal(fileTones.length, 15);
  assert.ok(!fileTones.some((t) => t.name.includes('أفضل رنين المنبه')));
  const sources = JSON.parse(await readFile(new URL('../data/tone-sources.json', import.meta.url), 'utf8'));
  assert.equal(sources.tones.length, 15);
  for (const tone of fileTones) {
    assert.equal(TONE_FILES[tone.id], tone.file, tone.id);
    const info = await stat(new URL(`../${tone.file}`, import.meta.url));
    assert.ok(info.size > 10000, tone.file);
    const doc = sources.tones.find((s) => s.id === tone.id);
    assert.ok(doc?.sourceUrl && doc?.license, `documented ${tone.id}`);
  }
  const legacy = defaultState();
  legacy.alarms = [{ id: 'a1', time: '06:00', tone: 'shrill' }, { id: 'a2', time: '07:00', tone: 'calm' }];
  const migrated = migrate(legacy);
  assert.equal(migrated.alarms[0].tone, 'beep');
  assert.equal(migrated.alarms[1].tone, 'wind-chimes');
  assert.equal(defaultState().settings.alarmVolume, 1);
  const bad = defaultState();
  bad.settings.alarmVolume = 99;
  assert.equal(migrate(bad).settings.alarmVolume, 1.5);
});

test('no visible null text and no update prompt in the shell', async () => {
  const [index, app, ui, adhkarView] = await Promise.all([
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/ui.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/views/adhkar.js', import.meta.url), 'utf8'),
  ]);
  assert.ok(!index.includes('update-banner'));
  assert.ok(!index.includes('يتوفر تحديث جديد'));
  assert.ok(!app.includes('update-banner'));
  assert.ok(index.includes('stop-audio-btn'));
  assert.ok(app.includes('stopAllAudio'));
  // Conditional children must never reach native replaceChildren/append,
  // which would stringify null into visible text.
  assert.ok(ui.includes('export function setChildren'));
  assert.ok(adhkarView.includes('setChildren(progressWrap'));
  assert.ok(!/replaceChildren\([^)]*: null/.test(adhkarView));
});

test('audit regressions: uthmani search, corrupt state, Other method, high tones', () => {
  assert.equal(normalizeArabic('ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ'), 'الحمد لله رب العالمين');
  assert.equal(normalizeArabic('ٱللَّهُ لَآ إِلَٰهَ إِلَّا هُوَ'), 'الله لا اله الا هو');
  assert.ok(!METHODS.some((m) => m.id === 'Other'));
  const corrupt = migrate({ version: 2, settings: null, adhkar: null, tasbih: 'x', quran: 7 });
  assert.equal(corrupt.settings.method, 'UmmAlQura');
  const evil = defaultState();
  evil.settings.method = 'Other';
  evil.settings.reciter = '../../evil';
  evil.quran.lastRead = { surah: 999, ayah: 1 };
  evil.quran.bookmarks = [null, { surah: 2, ayah: 255 }];
  evil.quran.read = { 99999: '2026-12-08', 5: '2026-12-08' };
  evil.quran.khatmah = { startDate: '2026-12-08', days: 0 };
  const clean = migrate(evil);
  assert.equal(clean.settings.method, 'MuslimWorldLeague');
  assert.equal(clean.settings.reciter, 'Alafasy_128kbps');
  assert.equal(clean.quran.lastRead, null);
  assert.equal(clean.quran.bookmarks.length, 1);
  assert.deepEqual(Object.keys(clean.quran.read), ['5']);
  assert.equal(clean.quran.khatmah, null);
  assert.equal(Object.keys(TONE_FILES).length, 15);
  const alarm = { ...defaultAlarm(), time: '07:00', createdAt: new Date(2026, 0, 5, 7, 2).getTime() };
  assert.equal(dueAlarmOccurrence(alarm, new Date(2026, 0, 5, 7, 3)), null);
  // DST spring-forward day in Paris is 23 hours: 00:30 CET -> next midnight CEST = 22.5h.
  const ms = msUntilMidnightInTz('Europe/Paris', new Date('2026-03-28T23:30:00Z'));
  assert.ok(Math.abs(ms - 22.5 * 3600000) < 5000, `DST midnight ${ms}`);
});

test('alarm tone list is 15 file tones plus adhan; version visible', async () => {
  const ids = ALARM_TONES.map((t) => t.id);
  assert.equal(ids.length, 16);
  assert.equal(ids.at(-1), 'adhan');
  for (const id of ids.slice(0, -1)) assert.ok(TONE_FILES[id], `file ${id}`);
  const [more, pkg] = await Promise.all([
    readFile(new URL('../js/views/more.js', import.meta.url), 'utf8'),
    readFile(new URL('../package.json', import.meta.url), 'utf8'),
  ]);
  const version = JSON.parse(pkg).version;
  assert.equal(version, '1.3.2');
  assert.ok(more.includes(`APP_VERSION = '${version}'`));
  assert.ok(more.includes('الإصدار ${APP_VERSION}'));
});

test('quran reader bar is compact with collapsible tools and all controls kept', async () => {
  const [view, css] = await Promise.all([
    readFile(new URL('../js/views/quran.js', import.meta.url), 'utf8'),
    readFile(new URL('../css/app.css', import.meta.url), 'utf8'),
  ]);
  // Collapsed by default, toggle exposes state to assistive tech.
  assert.ok(view.includes('let readerToolsOpen = false;'));
  assert.ok(view.includes("'aria-expanded': String(readerToolsOpen)"));
  assert.ok(view.includes("'aria-controls': 'reader-tools'"));
  assert.ok(view.includes("class: 'reader-tools', id: 'reader-tools', hidden: !readerToolsOpen"));
  assert.ok(view.includes("class: 'reader-bar-main'"));
  // Every pre-existing tool remains available inside the panel.
  for (const label of [
    'إيقاف الصوت', 'تعليم حتى هنا كمقروء', 'علامة مرجعية', 'مشاركة الآية',
    'تلاوة متصلة للآيات التالية', "field('القارئ', reciterSelect)",
    "field('حجم الخط', fontRange)", 'السورة السابقة', 'فهرس السور', 'السورة التالية',
  ]) assert.ok(view.includes(label), label);
  assert.ok(view.includes('markBtn'));
  // Compact bar, bounded open panel, and end spacer clear of sticky/tab bars.
  assert.ok(css.includes('.reader-tools-toggle { min-width: 96px; }'));
  assert.ok(css.includes('max-height: 52dvh; overflow-y: auto;'));
  assert.ok(css.includes('.quran-end-spacer'));
  assert.ok(view.includes("class: 'quran-end-spacer'"));
});
