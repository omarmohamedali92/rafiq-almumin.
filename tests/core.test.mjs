import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

import { createPrayerEngine, qiblaBearingFormula, METHODS } from '../js/prayer.js';
import { dateKeyInTz, addDaysToKey, hijriParts, msUntilMidnightInTz, formatCountdownAr, formatClockTime } from '../js/time.js';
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
import { TONE_FILES, TonePlayer } from '../js/tones.js';
import { CounterSound } from '../js/counter-sound.js';
import {
  BackgroundKeepAlive, shouldRunBackgroundKeepAlive, KEEPALIVE_SRC, KEEPALIVE_WINDOW_MS,
  PRAYER_KEEPALIVE_WINDOW_MS,
} from '../js/background-audio.js';
import {
  PrearmedAudio, ALARM_ARM_WINDOW_MS, PRAYER_ARM_WINDOW_MS,
  NEAR_ZERO_GAIN, shouldArmAt, isTooLateToSound,
  ADHAN_LATE_TOLERANCE_MS, ALARM_LATE_TOLERANCE_MS,
} from '../js/prearmed-audio.js';
import {
  AdhanGuard, shouldUnlockAudioFromGesture, isAdhanSessionValidOnResume,
  shouldReloadForServiceWorkerUpdate,
} from '../js/adhan-guard.js';
import {
  citySourceDescription, compassHeadingFromEvent, geolocationErrorMessage,
  headingDifference, qiblaMarkerPosition, resolveCurrentPlace, smoothHeading,
} from '../js/location.js';
import { ALARM_TONES } from '../js/alarms.js';
import { createAnalytics, sanitizeEvent, ANALYTICS_ENDPOINT } from '../js/analytics.js';
import {
  markRead, readOnDate, khatmahProgress, globalIndex, fromGlobalIndex, ayahAudioUrl,
  BASMALA_TEXT, splitAyahBasmala, displayAyahText, normalizeQuranAyahs,
  indexQuranText, searchQuran,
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
    ayahAudioUrl('Husary_Muallim_128kbps', 1, 1),
    'https://everyayah.com/data/Husary_Muallim_128kbps/001001.mp3',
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
  const alarm = { ...defaultAlarm(), id: 'a2', time: '07:00', repeat: 'daily', createdAt: new Date(2026, 11, 1).getTime() };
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
  assert.ok(!index.includes('stop-audio-btn'));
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
  assert.equal(version, '1.4.12');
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


// --- Ordinary-alarm sound regression tests (iPhone autoplay) ---
// The bug: a fresh Audio element was created at fire time, never unlocked
// by a user gesture, so iOS rejected play() and the alarm rang silently.
function fakeAudioClass(playResults = []) {
  const instances = [];
  class FakeAudio {
    constructor() {
      this.src = ''; this.loop = false; this.muted = false; this.volume = 1;
      this.currentTime = 0; this.paused = true; this.listeners = {};
      this.playCalls = 0; this.mutedAtPlay = [];
      instances.push(this);
    }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    load() {}
    pause() { this.paused = true; }
    removeAttribute() { this.src = ''; }
    play() {
      this.playCalls += 1;
      this.mutedAtPlay.push(this.muted);
      const result = playResults.length ? playResults.shift() : 'ok';
      if (result === 'reject') return Promise.reject(new Error('NotAllowedError'));
      this.paused = false;
      return Promise.resolve();
    }
  }
  return { FakeAudio, instances };
}
function fakeContextClass({ resumeWorks = true } = {}) {
  const made = { oscillators: 0 };
  class FakeContext {
    constructor() { this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
    async resume() { if (resumeWorks) this.state = 'running'; }
    createOscillator() {
      made.oscillators += 1;
      return { type: '', frequency: { value: 0 }, connect: (n) => n, start() {}, stop() {} };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect: (n) => n,
      };
    }
  }
  return { FakeContext, made };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('tone player reuses one element, primes muted, stop keeps src loaded', async () => {
  const { FakeAudio, instances } = fakeAudioClass();
  const { FakeContext } = fakeContextClass();
  const player = new TonePlayer({ AudioCtor: FakeAudio, AudioContextCtor: FakeContext });
  assert.equal(await player.prime('beep'), true);
  assert.equal(instances.length, 1);
  assert.deepEqual(instances[0].mutedAtPlay, [true]); // priming is silent
  assert.equal(instances[0].muted, false); // restored for the real ring
  assert.equal(player.play('beep', { loop: true, volume: 1.5 }), true);
  await flush();
  assert.equal(instances.length, 1, 'same unlocked element rings the alarm');
  assert.equal(instances[0].volume, 1, 'volume above 1 clamps, never throws');
  assert.equal(player.playing, true);
  player.stop();
  assert.equal(player.playing, false);
  assert.equal(instances[0].src, TONE_FILES.beep, 'stop must not clear src/unlock');
});

test('blocked tone playback retries once then falls back to generated beeps', async () => {
  // prime() play + alarm attempt + one retry all reject -> beep fallback.
  const { FakeAudio, instances } = fakeAudioClass(['reject', 'reject', 'reject']);
  const { FakeContext, made } = fakeContextClass();
  let failures = 0;
  const player = new TonePlayer({
    AudioCtor: FakeAudio, AudioContextCtor: FakeContext,
    onFailure: () => { failures += 1; },
  });
  await player.prime('classic-clock');
  player.play('classic-clock', { loop: true });
  await flush(); await flush(); await flush();
  assert.equal(instances[0].playCalls, 3, 'prime + attempt + one retry');
  assert.ok(made.oscillators >= 3, 'fallback beep pattern started');
  assert.equal(player.playing, true, 'alarm is audibly ringing via fallback');
  assert.equal(failures, 0);
  player.stop();
  assert.equal(player.playing, false);
});

test('when no audio can start, onFailure fires instead of silent ringing', async () => {
  const { FakeAudio } = fakeAudioClass(['reject', 'reject']);
  const { FakeContext } = fakeContextClass({ resumeWorks: false });
  let failures = 0;
  const player = new TonePlayer({
    AudioCtor: FakeAudio, AudioContextCtor: FakeContext,
    onFailure: () => { failures += 1; },
  });
  player.play('beep', { loop: true });
  await flush(); await flush(); await flush();
  assert.equal(failures, 1);
  assert.equal(player.playing, false);
});

test('alarm sheet offers tap-to-ring and gestures prime audio (wiring)', async () => {
  const [app, alarmsView] = await Promise.all([
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/views/alarms.js', import.meta.url), 'utf8'),
  ]);
  assert.ok(app.includes('تشغيل الصوت الآن'));
  assert.ok(app.includes('unlockAudioFromGesture'));
  assert.ok(app.includes('playFallback'));
  assert.ok(alarmsView.includes('ctx.primeAlarmAudio(toneSelect.value)'));
  assert.ok(alarmsView.includes('ctx.primeAlarmAudio(alarm.tone)'));
});

test('audit fixes: first ayah read mark, import marker, counter bucket shape', () => {
  const state = defaultState();
  // globalIndex is 0-based: 1:1 is index 0 and must survive sanitize;
  // 6236 is not a real ayah and must be dropped.
  state.quran.read = { 0: '2026-12-08', 6235: '2026-12-08', 6236: '2026-12-08' };
  state.adhkar.counts = { morning: { date: '2026-12-08', items: [] } };
  state.settings.city.country = { bad: true };
  const clean = migrate(state);
  assert.deepEqual(Object.keys(clean.quran.read).sort(), ['0', '6235']);
  assert.deepEqual(clean.adhkar.counts.morning.items, {});
  assert.equal(clean.settings.city.country, '');
  const store = new Store({ getItem: () => null, setItem: () => {} });
  assert.throws(() => store.importJSON('{"settings":{}}'), /صالحة/);
  assert.throws(() => store.importJSON('x'.repeat(5 * 1024 * 1024 + 1)), /كبير/);
});

test('audit fixes: polar times finite, hijri weekday, countdown wording', async () => {
  const settings = defaultState().settings;
  settings.city = { name: 'Tromsø', lat: 69.6492, lon: 18.9553, tz: 'Europe/Oslo' };
  settings.method = 'MuslimWorldLeague';
  for (const key of ['2026-06-21', '2026-12-21']) {
    const times = engine.timesForDate(settings, key);
    for (const [id, at] of Object.entries(times)) {
      assert.ok(Number.isFinite(at.getTime()), `${key} ${id}`);
    }
    assert.ok(engine.nextPrayer(settings, key, new Date(`${key}T12:00:00Z`)));
  }
  // 2026-12-09 in Riyadh is Wednesday; a +1 Hijri offset must not move it.
  const hijri = hijriParts('Asia/Riyadh', new Date('2026-12-09T09:00:00Z'), 1);
  assert.equal(hijri.weekday, 'الأربعاء');
  assert.equal(formatCountdownAr(30000), 'بعد دقيقة');
  assert.equal(formatCountdownAr(0), 'الآن');
  const sw = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes('AUDIO_CACHE'));
  assert.ok(sw.includes('Promise.allSettled'));
  assert.ok(sw.includes("k.startsWith('zad-al-yawm-')"));
});

// --- Basmala heading regression tests (v1.3.4) ---
// The source prefixes the basmala to ayah 1; it must be a separate
// unnumbered heading, not part of ayah 1 (screenshot: Al-Baqarah 2:1).
test('basmala split: Baqarah, Fatiha, Tawbah, Naml edge cases', () => {
  const baqarah = splitAyahBasmala(2, 1, `${BASMALA_TEXT} الٓمٓ`);
  assert.equal(baqarah.basmala, BASMALA_TEXT);
  assert.equal(baqarah.text, 'الٓمٓ');
  // Plain/imla'i spelling variant also matches.
  assert.equal(
    displayAyahText(36, 1, 'بسم الله الرحمن الرحيم يسٓ'),
    'يسٓ',
  );
  // Al-Fatiha: basmala IS ayah 1, kept as-is with no separate heading.
  assert.deepEqual(splitAyahBasmala(1, 1, BASMALA_TEXT), { basmala: null, text: BASMALA_TEXT });
  // At-Tawbah: no basmala heading, ayah 1 untouched.
  const tawbah = 'بَرَآءَةٌ مِّنَ ٱللَّهِ وَرَسُولِهِۦٓ';
  assert.deepEqual(splitAyahBasmala(9, 1, tawbah), { basmala: null, text: tawbah });
  // An-Naml: heading separated from 27:1; basmala inside 27:30 intact.
  assert.equal(displayAyahText(27, 1, `${BASMALA_TEXT} طسٓ`), 'طسٓ');
  const naml30 = `إِنَّهُۥ مِن سُلَيْمَٰنَ وَإِنَّهُۥ ${BASMALA_TEXT} أَلَّا تَعْلُوا۟ عَلَىَّ`;
  assert.deepEqual(splitAyahBasmala(27, 30, naml30), { basmala: null, text: naml30 });
  // Only ayah 1 is touched, and near-miss openings are not mangled.
  assert.equal(displayAyahText(2, 2, `${BASMALA_TEXT} ذَٰلِكَ`), `${BASMALA_TEXT} ذَٰلِكَ`);
  const nearMiss = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ شَىْءٌ';
  assert.equal(displayAyahText(50, 1, nearMiss), nearMiss);
  // Already-clean ayah 1 still gets the heading, text unchanged.
  assert.deepEqual(splitAyahBasmala(2, 1, 'الٓمٓ'), { basmala: BASMALA_TEXT, text: 'الٓمٓ' });
});

test('basmala split applies to cached text and search without re-download', () => {
  const cached = {
    edition: 'quran-uthmani',
    ayahs: [
      { s: 1, a: 1, t: BASMALA_TEXT },
      { s: 2, a: 1, t: `${BASMALA_TEXT} الٓمٓ` },
      { s: 9, a: 1, t: 'بَرَآءَةٌ مِّنَ ٱللَّهِ' },
      { s: 27, a: 30, t: `وَإِنَّهُۥ ${BASMALA_TEXT} أَلَّا تَعْلُوا۟` },
    ],
  };
  const stored = indexQuranText(cached);
  assert.equal(stored.bySurah.get(2)[0].t, 'الٓمٓ');
  assert.equal(stored.basmalaBySurah.get(2), BASMALA_TEXT);
  assert.equal(stored.basmalaBySurah.has(1), false);
  assert.equal(stored.basmalaBySurah.has(9), false);
  assert.equal(stored.bySurah.get(1)[0].t, BASMALA_TEXT);
  assert.ok(stored.bySurah.get(27)[0].t.includes(BASMALA_TEXT));
  // The cached record itself is not mutated.
  assert.equal(cached.ayahs[1].t, `${BASMALA_TEXT} الٓمٓ`);
  // Normalizing a fresh download is idempotent.
  const once = normalizeQuranAyahs(cached.ayahs);
  assert.deepEqual(normalizeQuranAyahs(once), once);
  assert.equal(once[1].t, 'الٓمٓ');

  const meta = { surahs: Array.from({ length: 114 }, (_, i) => ({ name: `سورة ${i + 1}` })) };
  const hits = searchQuran(stored, meta, 'بسم الله الرحمن الرحيم');
  // Fatiha 1:1 and Naml 27:30 only — not every surah's ayah 1.
  assert.deepEqual(hits.map((h) => [h.surah, h.ayah]), [[1, 1], [27, 30]]);
  const alm = searchQuran(stored, meta, 'الم');
  assert.equal(alm.length, 1);
  assert.deepEqual([alm[0].surah, alm[0].ayah, alm[0].text], [2, 1, 'الٓمٓ']);
});

test('reader: basmala heading, sticky surah name + prev/next, natural spacing', async () => {
  const [view, css, sw] = await Promise.all([
    readFile(new URL('../js/views/quran.js', import.meta.url), 'utf8'),
    readFile(new URL('../css/app.css', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
  ]);
  // Both navigation buttons visible at the top, above the text card,
  // disabled only at surah 1 / 114 — no need to open «الأدوات».
  const navAt = view.indexOf("class: 'surah-nav'");
  assert.ok(navAt > 0 && navAt < view.indexOf("class: 'quran-text card'"));
  const nav = view.slice(navAt, view.indexOf("class: 'quran-text card'"));
  assert.ok(nav.includes("text: 'السورة السابقة'"));
  assert.ok(nav.includes("text: 'السورة التالية'"));
  assert.ok(nav.includes('disabled: surahNumber <= 1'));
  assert.ok(nav.includes('disabled: surahNumber >= 114'));
  // Duplicates removed from the tools panel; index remains there.
  const tools = view.slice(view.indexOf('const toolsPanel'));
  assert.ok(!tools.includes('السورة السابقة') && !tools.includes('السورة التالية'));
  assert.ok(tools.includes('فهرس السور'));
  // Basmala heading rendered before the ayah nodes; share strips it too.
  assert.ok(view.includes("class: 'basmala'"));
  assert.ok(view.indexOf("class: 'basmala'") < view.indexOf('const ayahNodes'));
  assert.ok(view.includes('displayAyahText(surahNumber, selected, ayah.t)'));
  // No justified stretching of short lines; comfortable nav tap targets.
  const quranText = css.slice(css.indexOf('.quran-text {'), css.indexOf('.quran-text .ayah'));
  assert.ok(quranText.includes('text-align: start'));
  assert.ok(!quranText.includes('justify'));
  assert.ok(css.includes('.surah-nav-btn'));
  assert.ok(css.includes('min-height: 48px'));
  // Name + meta + both buttons live in one sticky block pinned below the
  // app header (safe-area aware), opaque so ayahs don't show through,
  // below the header (z 30) and above the bottom reader bar (z 20).
  const stickyAt = view.indexOf("class: 'surah-sticky'");
  assert.ok(stickyAt > 0 && stickyAt < navAt);
  const stickyBlock = view.slice(stickyAt, view.indexOf("class: 'quran-text card'"));
  assert.ok(stickyBlock.includes("class: 'surah-name', text: surah.name"));
  assert.ok(stickyBlock.includes("class: 'surah-meta'"));
  assert.ok(stickyBlock.includes("class: 'surah-nav'"));
  const stickyCss = css.slice(css.indexOf('.surah-sticky {'), css.indexOf('.surah-head {'));
  assert.ok(stickyCss.includes('position: sticky'));
  assert.ok(stickyCss.includes('top: var(--header-h)'));
  assert.ok(stickyCss.includes('z-index: 25'));
  assert.ok(stickyCss.includes('background: var(--bg)'));
  assert.ok(css.includes('--header-h: calc(env(safe-area-inset-top, 0px)'));
  // Scrolled-to ayahs/basmala clear the header + sticky block.
  assert.ok(css.includes('scroll-margin-top: calc(var(--header-h)'));
  assert.ok(sw.includes("zad-al-yawm-v36"));
});

test('qibla marker and needle geometry wraps across 0/360', () => {
  // Aligned: marker at the top of the dial, needle unrotated.
  const aligned = qiblaMarkerPosition(243.8, 243.8);
  assert.equal(aligned.angle, 0);
  assert.ok(Math.abs(aligned.left - 50) < 1e-9);
  assert.ok(Math.abs(aligned.top - 12) < 1e-9); // 50 - 38 radius
  // Wrap-around: bearing just past north, heading just before it.
  const right = qiblaMarkerPosition(10, 350);
  assert.equal(right.angle, 20);
  assert.ok(right.left > 50 && right.top < 50);
  const left = qiblaMarkerPosition(350, 10);
  assert.equal(left.angle, -20);
  assert.ok(left.left < 50 && left.top < 50);
  // Marker stays on the 38% radius circle for arbitrary headings, so the
  // 38%-tall needle tip always meets it.
  for (const [bearing, heading] of [[0, 0], [90, 200], [243.8, 10], [359, 1], [180, 0]]) {
    const pos = qiblaMarkerPosition(bearing, heading);
    const dist = Math.hypot(pos.left - 50, pos.top - 50);
    assert.ok(Math.abs(dist - 38) < 1e-9, `${bearing}/${heading} dist ${dist}`);
    assert.equal(pos.angle, headingDifference(bearing, heading));
  }
});

test('qibla page: dark emerald dial, gold needle, guidance pill (v1.3.5)', async () => {
  const [view, css, sw] = await Promise.all([
    readFile(new URL('../js/views/prayer.js', import.meta.url), 'utf8'),
    readFile(new URL('../css/app.css', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
  ]);
  const qibla = view.slice(view.indexOf('export function renderQibla'),
    view.indexOf('// ---- City & location settings ----'));
  // Dark panel + dial decorations + guidance pill + gold location button.
  for (const cls of [
    'qibla-panel', 'dial-ticks', 'dial-star', 'compass-notch',
    'qibla-guidance', 'qibla-guide-main', 'qibla-guide-sub', 'btn btn-gold',
  ]) assert.ok(qibla.includes(cls), cls);
  // Needle rotates with the marker from the shared geometry helper.
  assert.ok(qibla.includes('qiblaMarkerPosition(bearing, heading)'));
  assert.ok(qibla.includes('needle.style.transform = `rotate(${pos.angle}deg)`'));
  // Guidance states preserved: angle before live, turn direction, aligned.
  assert.ok(qibla.includes('من الشمال باتجاه عقارب الساعة'));
  assert.ok(qibla.includes("diff > 0 ? 'يمينًا' : 'يسارًا'"));
  assert.ok(qibla.includes('أنت تواجه القبلة الآن ✓'));
  assert.ok(qibla.includes('Math.abs(diff) <= 5'));
  // Existing flows untouched: location, compass permission, cleanup, aria.
  for (const keep of [
    'استخدم موقعي الحالي', 'تفعيل البوصلة', 'DeviceOrientationEvent.requestPermission',
    'ctx.onCleanup', 'بوصلة القبلة. زاوية القبلة', 'smoothHeading(smoothedHeading, heading, 0.25)',
  ]) assert.ok(qibla.includes(keep), keep);
  // Dial styling: dark emerald face, gold ring/ticks/needle, cream cardinals.
  const dialCss = css.slice(css.indexOf('/* Qibla'), css.indexOf('/* Table'));
  assert.ok(dialCss.includes('radial-gradient(circle at 35% 28%, #16624d'));
  assert.ok(dialCss.includes('border: 3px solid #c69c42'));
  assert.ok(dialCss.includes('repeating-conic-gradient'));
  assert.ok(dialCss.includes('color: #f5efdc'));
  assert.ok(dialCss.includes('height: 38%'));
  assert.ok(dialCss.includes('transform-origin: 50% 100%'));
  assert.ok(css.includes('.btn-gold'));
  assert.ok(sw.includes('zad-al-yawm-v36'));
});

test('adhkar references are Arabic only, citations preserved (v1.3.7)', async () => {
  const data = JSON.parse(await readFile(new URL('../data/adhkar.json', import.meta.url), 'utf8'));
  const items = data.categories.flatMap((c) => c.items);
  assert.equal(items.length, 86);
  for (const item of items) {
    assert.ok(!/[A-Za-z]/.test(item.reference), `${item.id}: ${item.reference}`);
  }
  assert.ok(!/[A-Za-z]/.test(data.source), 'adhkar home source line is Arabic');
  const byId = new Map(items.map((i) => [i.id, i.reference]));
  assert.equal(byId.get('duas-8'),
    'رواه ابن ماجه في السنن رقم 3803 والحاكم في المستدرك (1/499)');
  assert.equal(byId.get('after-prayer-3'), 'رواه البخاري رقم 844 ومسلم رقم 593');
  assert.equal(byId.get('duas-1'),
    'سورة البقرة: 201، ورواه البخاري: 6389 ومسلم: 2690');
  assert.ok(byId.get('after-prayer-9').includes('صحّحه ابن حبان'));
  assert.ok(byId.get('after-prayer-9').includes('بلوغ المرام'));
  assert.ok(byId.get('duas-daily-35').includes('صحّحه الألباني في الإرواء، 1/115'));
  assert.equal(byId.get('after-prayer-5'), 'أذكار موثقة المصدر');
  // Full dataset attribution stays in the credits, not under each dhikr.
  const more = await readFile(new URL('../js/views/more.js', import.meta.url), 'utf8');
  assert.ok(more.includes('fitrahive/dua-dhikr (MIT)'));
});

test('counter sound: soft tap, completion chime, undo, stop, no stacking', async () => {
  const made = { oscillators: [], gains: [], resumes: 0 };
  class FakeCounterContext {
    constructor() { this.state = 'suspended'; this.currentTime = 10; this.destination = {}; }
    async resume() { made.resumes += 1; this.state = 'running'; }
    createOscillator() {
      const osc = {
        type: '', frequency: { value: 0 }, onended: null,
        connect: (n) => n, start() {}, stop() {},
      };
      made.oscillators.push(osc);
      return osc;
    }
    createGain() {
      const gain = {
        gain: {
          peaks: [],
          setValueAtTime() {},
          exponentialRampToValueAtTime(v) { this.peaks.push(v); },
          cancelScheduledValues() {},
        },
        connect: (n) => n,
      };
      made.gains.push(gain);
      return gain;
    }
  }
  const sound = new CounterSound({ AudioContextCtor: FakeCounterContext });
  assert.equal(sound.play('tap', { count: 1, volume: 1 }), true);
  assert.equal(made.resumes, 1, 'tap gesture resumes the context');
  assert.equal(sound.active.size, 2, 'fundamental + quiet harmonic');
  const firstFreq = made.oscillators[0].frequency.value;
  // Rapid second tap replaces the first instead of stacking, pitch rises.
  sound.play('tap', { count: 2, volume: 1 });
  assert.equal(sound.active.size, 2, 'rapid taps do not stack');
  assert.ok(made.oscillators[2].frequency.value > firstFreq, 'gentle pitch rise');
  // Completion is a distinct three-note chime (6 oscillators with harmonics).
  const beforeComplete = made.oscillators.length;
  sound.play('complete', { count: 3, volume: 1 });
  assert.equal(made.oscillators.length - beforeComplete, 6);
  assert.equal(sound.active.size, 6);
  // Undo is lower and softer; volume above 1 clamps to the modest peak.
  sound.play('undo', { volume: 1.5 });
  assert.ok(made.oscillators.at(-2).frequency.value < firstFreq);
  assert.ok(Math.max(...made.gains.at(-2).gain.peaks) <= 0.061);
  // Global stop silences everything immediately.
  sound.stop();
  assert.equal(sound.active.size, 0);
  // Wiring: counter/tasbih play it, app stop-all silences it, precached.
  const [view, app, sw] = await Promise.all([
    readFile(new URL('../js/views/adhkar.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
  ]);
  assert.ok(view.includes("playCounterSound(next >= item.repeat ? 'complete' : 'tap'"));
  assert.ok(view.includes("playCounterSound(next === target ? 'complete' : 'tap'"));
  assert.ok(view.includes("playCounterSound('undo'"));
  assert.ok(app.includes('stopCounterSound();'));
  assert.ok(sw.includes("'./js/counter-sound.js'"));
  assert.ok(sw.includes('zad-al-yawm-v36'));
});

test('background alarm mode: opt-in, 2h window, keep-alive lifecycle (v1.3.8)', async () => {
  // Default off, persisted/sanitized as a strict boolean.
  assert.equal(defaultState().settings.alarmBackgroundMode, false);
  const on = defaultState();
  on.settings.alarmBackgroundMode = true;
  assert.equal(migrate(on).settings.alarmBackgroundMode, true);
  const junk = defaultState();
  junk.settings.alarmBackgroundMode = 'yes';
  assert.equal(migrate(junk).settings.alarmBackgroundMode, false);

  // Window logic: only when opted in AND next alarm within 2 hours.
  const now = new Date(2026, 0, 5, 6, 0).getTime(); // 06:00 local
  const soon = { ...defaultAlarm(), time: '07:30', enabled: true };
  const tomorrow = { ...defaultAlarm(), time: '05:00', enabled: true };
  const disabled = { ...soon, enabled: false };
  const snoozed = { ...defaultAlarm(), time: '23:00', enabled: true, snoozeUntil: now + 10 * 60000 };
  assert.equal(KEEPALIVE_WINDOW_MS, 2 * 60 * 60 * 1000);
  assert.equal(shouldRunBackgroundKeepAlive({ alarmBackgroundMode: true }, [soon], now), true);
  assert.equal(shouldRunBackgroundKeepAlive({ alarmBackgroundMode: true }, [tomorrow], now), false);
  assert.equal(shouldRunBackgroundKeepAlive({ alarmBackgroundMode: true }, [disabled], now), false);
  assert.equal(shouldRunBackgroundKeepAlive({ alarmBackgroundMode: true }, [snoozed], now), true);
  assert.equal(shouldRunBackgroundKeepAlive({ alarmBackgroundMode: false }, [soon], now), false);
  assert.equal(shouldRunBackgroundKeepAlive({ alarmBackgroundMode: true }, [], now), false);

  // Keep-alive element: single loop, idempotent start, suspend/resume, stop.
  const { FakeAudio, instances } = fakeAudioClass();
  const session = {
    metadata: null, playbackState: 'none', handlers: {},
    setActionHandler(name, fn) { this.handlers[name] = fn; },
  };
  class FakeMetadata { constructor(init) { Object.assign(this, init); } }
  let externalStops = 0;
  const keepAlive = new BackgroundKeepAlive({
    AudioCtor: FakeAudio, mediaSession: session, MediaMetadataCtor: FakeMetadata,
    onExternalStop: () => { externalStops += 1; },
  });
  assert.equal(keepAlive.start(), true);
  await Promise.resolve();
  assert.equal(instances.length, 1, 'one persistent element');
  assert.equal(instances[0].loop, true);
  assert.equal(instances[0].muted, false, 'never muted');
  assert.ok(instances[0].volume <= 0.01, 'near-silent element volume');
  assert.equal(keepAlive.playing, true);
  assert.equal(session.playbackState, 'playing');
  assert.equal(session.metadata.title, 'رفيق المؤمن');
  keepAlive.start(); keepAlive.start();
  assert.equal(instances.length, 1, 'rapid starts never stack loops');
  assert.equal(instances[0].playCalls, 1, 'already playing: no re-play');
  keepAlive.suspend();
  assert.equal(instances[0].paused, true);
  assert.equal(keepAlive.desired, true, 'suspend keeps desire for resume');
  keepAlive.resume();
  await Promise.resolve();
  assert.equal(keepAlive.playing, true, 'resumes after real audio');
  session.handlers.pause(); // lock-screen pause must stop, not fight user
  assert.equal(keepAlive.desired, false);
  assert.equal(externalStops, 1);
  keepAlive.start();
  await Promise.resolve();
  keepAlive.stop();
  assert.equal(keepAlive.desired, false);
  assert.equal(instances[0].paused, true);
  assert.equal(session.playbackState, 'none');

  // Rejected play() (autoplay policy) leaves desired=true for next gesture.
  const blocked = fakeAudioClass(['reject', 'ok']);
  const retry = new BackgroundKeepAlive({ AudioCtor: blocked.FakeAudio, mediaSession: null });
  retry.start();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(retry.playing, false);
  assert.equal(retry.desired, true);
  retry.start();
  await Promise.resolve();
  assert.equal(retry.playing, true);

  // Wiring: toggle + honest wording + notification prompt on alarms page,
  // catch-up listeners, global stop, precache (audio best-effort, not core).
  const [view, app, sw, asset] = await Promise.all([
    readFile(new URL('../js/views/alarms.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
    stat(new URL('../assets/keepalive.wav', import.meta.url)),
  ]);
  assert.ok(view.includes('وضع عمل المنبه في الخلفية'));
  assert.ok(view.includes('استهلاك خفيف'));
  assert.ok(view.includes('خلال ساعتين'));
  assert.ok(view.includes('لا بعد إغلاقه تمامًا'));
  assert.ok(view.includes('s.settings.alarmBackgroundMode = checked'));
  assert.ok(view.includes('تفعيل إشعارات المنبه'));
  assert.ok(view.includes('Notification.requestPermission()'));
  assert.ok(view.includes("Notification.permission === 'default'"));
  assert.ok(view.includes('ctx.syncBackgroundKeepAlive({ fromGesture: true })'));
  assert.ok(app.includes("window.addEventListener('pageshow', catchUpAlarmChecks)"));
  assert.ok(app.includes("window.addEventListener('focus', catchUpAlarmChecks)"));
  assert.ok(app.includes('showSystemNotification(title, body, `alarm-${alarm.id}`, true)'));
  assert.ok(app.includes('keepAliveSuppressed = true;'));
  assert.ok(app.includes('backgroundKeepAlive.suspend();'));
  assert.ok(sw.includes("'./js/background-audio.js'"));
  assert.ok(sw.includes('zad-al-yawm-v36'));
  const audioPrecache = sw.slice(sw.indexOf('AUDIO_PRECACHE'));
  assert.ok(audioPrecache.includes("'./assets/keepalive.wav'"));
  const corePrecache = sw.slice(sw.indexOf('CORE_PRECACHE'), sw.indexOf('AUDIO_CACHE'));
  assert.ok(!corePrecache.includes('keepalive'), 'keep-alive audio is best-effort, not atomic core');
  assert.ok(asset.size > 10000 && asset.size < 100000, 'tiny local loop asset');
});

test('background alarm sound: rings through live keep-alive session (v1.4.0)', async () => {
  // TonePlayer reports genuinely-audible state, not just attempted.
  const tones = fakeAudioClass();
  const { FakeContext } = fakeContextClass();
  const player = new TonePlayer({ AudioCtor: tones.FakeAudio, AudioContextCtor: FakeContext });
  assert.equal(player.isSoundPlaying, false);
  player.play('beep', { loop: true });
  await flush();
  assert.equal(player.isSoundPlaying, true, 'confirmed playback is audible');
  tones.instances[0].pause();
  tones.instances[0].listeners.pause(); // iOS pauses element in background
  assert.equal(player.playing, true, 'tone still selected');
  assert.equal(player.isSoundPlaying, false, 'paused element is not ringing');
  player.stop();
  assert.equal(player.isSoundPlaying, false);

  // Keep-alive element swaps to the tone without collapsing the session.
  const ka = fakeAudioClass();
  const keepAlive = new BackgroundKeepAlive({ AudioCtor: ka.FakeAudio, mediaSession: null });
  assert.equal(await keepAlive.playToneOverSession(TONE_FILES.beep, 1), false,
    'no live session yet: caller must fall back');
  keepAlive.start();
  await flush();
  assert.equal(keepAlive.playing, true);
  assert.equal(await keepAlive.playToneOverSession(TONE_FILES.beep, 1), true);
  assert.equal(ka.instances.length, 1, 'same already-playing element rings');
  assert.equal(ka.instances[0].src, TONE_FILES.beep);
  assert.equal(ka.instances[0].volume, 1);
  assert.equal(keepAlive.isTonePlaying, true);
  keepAlive.suspend(); // registration/sync must never silence the alarm
  assert.equal(ka.instances[0].paused, false, 'suspend does not pause ringing tone');
  assert.equal(keepAlive.isTonePlaying, true);
  keepAlive.stopTone();
  await flush();
  assert.equal(ka.instances[0].src, KEEPALIVE_SRC, 'restores near-silent loop');
  assert.ok(ka.instances[0].volume <= 0.01);
  assert.equal(keepAlive.playing, true, 'session continues after tone');
  // Rejected swap restores the loop and reports failure for fallback.
  const blocked = fakeAudioClass(['ok', 'reject', 'ok']);
  const retry = new BackgroundKeepAlive({ AudioCtor: blocked.FakeAudio, mediaSession: null });
  retry.start();
  await flush();
  assert.equal(await retry.playToneOverSession(TONE_FILES.beep, 1), false);
  await flush();
  assert.equal(blocked.instances[0].src, KEEPALIVE_SRC);
  assert.equal(retry.isTonePlaying, false);
  retry.stop();

  // Wiring: no suspend at fire time, retry on return/tap, sheet kept,
  // notification not silent, silent-switch hint, no floating button.
  const [app, view, index] = await Promise.all([
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/views/alarms.js', import.meta.url), 'utf8'),
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
  ]);
  assert.ok(app.includes('playToneOverSession(toneFile, volume)'));
  assert.ok(!app.includes('ringingAlarmId = alarm.id;\n  backgroundKeepAlive.suspend()'));
  assert.ok(app.includes('if (ringingAlarmId) {'));
  assert.ok(app.includes('ensureRingingSheetVisible();'));
  assert.ok(app.includes('retryRingingAlarmSound();'));
  assert.ok(app.includes('if (isAlarmSoundActuallyPlaying()) return false;'));
  assert.ok(app.includes('state.soundMutedByUser'));
  assert.ok(app.includes('silent: false'));
  assert.ok(view.includes('وضع الصامت'));
  assert.ok(view.includes('صوت إشعارات'));
  assert.ok(!index.includes('stop-audio-btn'), 'no floating stop button');
});

test('alarm time displays 12-hour with ص/م', () => {
  assert.equal(formatClockTime('08:53'), '8:53 ص');
  assert.equal(formatClockTime('20:53'), '8:53 م');
  assert.equal(formatClockTime('00:05'), '12:05 ص');
  assert.equal(formatClockTime('12:00'), '12:00 م');
});


test('pre-armed background sound: alarm gain raise and scheduled adhan (v1.4.3)', async () => {
  const made = { gains: [], sources: [] };
  class FakePrearmedContext {
    constructor() {
      this.state = 'suspended'; this.currentTime = 100;
      this.sampleRate = 44100; this.destination = {};
    }
    async resume() { this.state = 'running'; }
    createGain() {
      const node = {
        gain: {
          value: 1, events: [],
          setValueAtTime(v, t) { this.value = v; this.events.push(['set', v, t]); },
          linearRampToValueAtTime(v, t) { this.events.push(['ramp', v, t]); },
          cancelScheduledValues(t) { this.events.push(['cancel', t]); },
        },
        connect: (n) => n, disconnect() {},
      };
      made.gains.push(node);
      return node;
    }
    createBufferSource() {
      const source = {
        buffer: null, loop: false, onended: null,
        startCalls: [], stopCalls: 0,
        connect: (n) => n, disconnect() {},
        start(t = 0) { this.startCalls.push(t); },
        stop() { this.stopCalls += 1; },
      };
      made.sources.push(source);
      return source;
    }
    createBuffer(channels, length) {
      return { duration: 1, getChannelData: () => new Float32Array(length) };
    }
    async decodeAudioData() { return { duration: 42 }; }
  }
  const fetchFn = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  let ended = [];
  const prearmed = new PrearmedAudio({
    AudioContextCtor: FakePrearmedContext, fetchFn,
    onEnded: (key) => ended.push(key),
  });
  assert.equal(await prearmed.unlock(), true, 'gesture resumes context');

  // Alarm: looping source already rendering silently before fire time.
  const alarmAt = Date.now() + 120000;
  assert.equal(await prearmed.arm({
    key: 'alarm', file: TONE_FILES.beep, at: alarmAt, loop: true, volume: 0.8,
  }), true);
  assert.equal(prearmed.isReady('alarm'), true);
  assert.equal(made.sources[0].loop, true);
  assert.deepEqual(made.sources[0].startCalls, [0], 'started before the alarm');
  assert.equal(made.gains[0].gain.value, NEAR_ZERO_GAIN, 'silent until fire time');
  assert.ok(made.gains[0].gain.events.some(([kind, v]) => kind === 'ramp' && v === 0.8),
    'gain raise scheduled on the audio clock');
  // Fire time: gain only, no new start/play.
  assert.equal(prearmed.raise('alarm', 0.8), true);
  assert.deepEqual(made.sources[0].startCalls, [0], 'no start() at fire time');
  assert.equal(made.gains[0].gain.value, 0.8);
  assert.equal(prearmed.isAudible('alarm'), true);
  prearmed.stop('alarm');
  assert.equal(made.gains[0].gain.value, NEAR_ZERO_GAIN, 'stop lowers gain');
  assert.equal(made.sources[0].stopCalls, 1);
  assert.equal(prearmed.isArmed('alarm'), false);

  // Adhan: scheduled in advance from its beginning, keeper loop runs.
  const adhanAt = Date.now() + 60000;
  assert.equal(await prearmed.arm({
    key: 'adhan', file: 'assets/adhan.mp3', at: adhanAt, loop: false, volume: 1,
  }), true);
  assert.equal(prearmed.isReady('adhan'), true);
  const adhanSource = made.sources[1]; // sources[2] is the silent keeper loop
  assert.equal(made.sources[2].loop, true, 'keeper loop renders until adhan');
  assert.equal(adhanSource.loop, false, 'adhan plays once, not looped');
  assert.equal(adhanSource.startCalls.length, 1);
  assert.ok(Math.abs(adhanSource.startCalls[0] - 160) < 1,
    'adhan start scheduled ~60s ahead on the audio clock');
  assert.equal(prearmed.raise('adhan', 1), true);
  assert.equal(adhanSource.startCalls.length, 1, 'no start() at prayer time');
  adhanSource.onended();
  assert.deepEqual(ended, ['adhan']);
  assert.equal(prearmed.isArmed('adhan'), false, 'released after adhan ends');

  // Decode failure: not armed, caller falls back to element paths.
  class BadDecodeContext extends FakePrearmedContext {
    async decodeAudioData() { throw new Error('decode failed'); }
  }
  const broken = new PrearmedAudio({ AudioContextCtor: BadDecodeContext, fetchFn });
  await broken.unlock();
  assert.equal(await broken.arm({
    key: 'alarm', file: TONE_FILES.beep, at: Date.now() + 60000, loop: true,
  }), false);
  assert.equal(broken.isArmed('alarm'), false);
  assert.equal(broken.raise('alarm'), false);

  // Arming windows + prayer keep-alive window.
  const now = Date.now();
  assert.equal(ALARM_ARM_WINDOW_MS, 15 * 60000);
  assert.equal(PRAYER_ARM_WINDOW_MS, 30 * 60000);
  assert.equal(shouldArmAt(now + 10 * 60000, now, ALARM_ARM_WINDOW_MS), true);
  assert.equal(shouldArmAt(now + 20 * 60000, now, ALARM_ARM_WINDOW_MS), false);
  assert.equal(shouldArmAt(now - 1000, now, ALARM_ARM_WINDOW_MS), false);
  assert.equal(PRAYER_KEEPALIVE_WINDOW_MS, 30 * 60000);
  assert.equal(shouldRunBackgroundKeepAlive(
    { alarmBackgroundMode: true }, [], now, now + 20 * 60000), true,
    'keep-alive covers prayer adhan within 30 minutes');
  assert.equal(shouldRunBackgroundKeepAlive(
    { alarmBackgroundMode: true }, [], now, now + 40 * 60000), false);
  assert.equal(shouldRunBackgroundKeepAlive(
    { alarmBackgroundMode: false }, [], now, now + 20 * 60000), false);

  // Wiring: pre-armed raise for both, readiness indicator, precache.
  const [app, alarmsView, prayerView, sw, index] = await Promise.all([
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/views/alarms.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/views/prayer.js', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
  ]);
  assert.ok(app.includes("prearmedAudio.raise('alarm', volume)"));
  assert.ok(app.includes("prearmedAudio.raise('adhan'"));
  assert.ok(app.includes('صوت الخلفية: جاهز ✓'));
  assert.ok(app.includes('silent: false'));
  assert.ok(alarmsView.includes('ctx.backgroundSoundReadiness()'));
  assert.ok(prayerView.includes('ctx.backgroundSoundReadiness()'));
  assert.ok(prayerView.includes('وضع عمل المنبه والأذان في الخلفية'));
  assert.ok(sw.includes("'./js/prearmed-audio.js'"));
  assert.ok(sw.includes('zad-al-yawm-v36'));
  assert.ok(sw.includes("new Request(url, { cache: 'reload' })"), 'precache bypasses HTTP cache so updates activate');
  assert.ok(!index.includes('stop-audio-btn'), 'no floating stop button');
});

test('never sound late: frozen-context adhan/alarm cancelled, on-time kept (v1.4.9)', async () => {
  assert.equal(ADHAN_LATE_TOLERANCE_MS, 2 * 60000);
  assert.equal(ALARM_LATE_TOLERANCE_MS, 5 * 60000);
  assert.equal(isTooLateToSound(1000, 1000 + 119000, ADHAN_LATE_TOLERANCE_MS), false);
  assert.equal(isTooLateToSound(1000, 1000 + 121000, ADHAN_LATE_TOLERANCE_MS), true);

  class FakeCtx {
    constructor() {
      this.state = 'suspended'; this.currentTime = 100;
      this.sampleRate = 44100; this.destination = {}; this.onstatechange = null;
    }
    async resume() { this.state = 'running'; this.onstatechange?.(); }
    createGain() {
      return { gain: { value: 1, setValueAtTime(v) { this.value = v; },
        linearRampToValueAtTime() {}, cancelScheduledValues() {} },
        connect: (n) => n, disconnect() {} };
    }
    createBufferSource() {
      return { buffer: null, loop: false, onended: null, stopCalls: 0,
        connect: (n) => n, disconnect() {}, start() {},
        stop() { this.stopCalls += 1; } };
    }
    createBuffer(ch, len) { return { duration: 1, getChannelData: () => new Float32Array(len) }; }
    async decodeAudioData() { return { duration: 240 }; }
  }
  const fetchFn = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  let now = 1_700_000_000_000;
  const audible = [];
  const pre = new PrearmedAudio({
    AudioContextCtor: FakeCtx, fetchFn, nowFn: () => now,
    onAudible: (key) => audible.push(key),
  });
  await pre.unlock();

  // Omar's case: adhan armed for Dhuhr, context frozen, app reopened
  // 82 minutes later. Unlock must cancel it BEFORE resuming.
  const dhuhr = now + 60000;
  assert.equal(await pre.arm({ key: 'adhan', file: 'assets/adhan.mp3', at: dhuhr }), true);
  pre.context.state = 'suspended'; // iOS froze the audio clock
  now = dhuhr + 82 * 60000;
  await pre.unlock();
  assert.equal(pre.isArmed('adhan'), false, 'late adhan cancelled, not sounded');
  assert.equal(pre.raise('adhan'), false);
  assert.deepEqual(audible, [], 'never became audible');

  // On-time adhan: becomes audible, onAudible fires (stop sheet),
  // and is not pruned while it is legitimately still playing.
  const asr = now + 60000;
  assert.equal(await pre.arm({ key: 'adhan', file: 'assets/adhan.mp3', at: asr }), true);
  now = asr + 30000;
  pre.checkAudible();
  assert.deepEqual(audible, ['adhan']);
  assert.equal(pre.isAudible('adhan'), true);
  now = asr + 3 * 60000; // past tolerance but confirmed on time, still playing
  assert.deepEqual(pre.pruneStale(), [], 'on-time adhan kept');
  assert.equal(pre.isArmed('adhan'), true);
  pre.stop('adhan');

  // Ordinary alarm tone: same guard with the 5-minute cap.
  const alarmAt = now + 60000;
  assert.equal(await pre.arm({
    key: 'alarm', file: TONE_FILES.beep, at: alarmAt, loop: true,
  }), true);
  now = alarmAt + 10 * 60000;
  assert.deepEqual(pre.pruneStale(), ['alarm'], 'late alarm tone cancelled');
  assert.equal(pre.raise('alarm'), false);

  // Wiring: prune before resume, stop sheet, media session, no late fire.
  const app = await readFile(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('prearmedAudio.pruneStale()'));
  assert.ok(app.includes('showAdhanStopSheet'));
  assert.ok(app.includes('إيقاف الصوت وإغلاق'));
  assert.ok(app.includes("setActionHandler('pause'"));
  assert.ok(app.includes("setActionHandler('stop'"));
  assert.ok(app.includes('const windowMs = ADHAN_LATE_TOLERANCE_MS'));
  assert.ok(!app.includes('stop-audio-btn'), 'no floating stop button');
});

test('tasbih offers the two dhikr with their rewards; long label persists (v1.4.9)', async () => {
  const view = await readFile(new URL('../js/views/adhkar.js', import.meta.url), 'utf8');
  const longLabel = 'لا إله إلا الله وحده لا شريك له، له الملك وله الحمد، وهو على كل شيء قدير';
  assert.ok(view.includes("'سبحان الله وبحمده'"));
  assert.ok(view.includes(longLabel));
  assert.ok(view.includes('حُطّت خطاياه وإن كانت مثل زبد البحر (رواه البخاري ومسلم)'));
  assert.ok(view.includes('تُغرس له نخلة في الجنة (رواه الترمذي)'));
  assert.ok(view.includes('كانت له عدل عشر رقاب'));
  assert.ok(view.includes('حرزًا من الشيطان يومه ذلك حتى يمسي'));
  assert.ok(view.includes('drawReward()'), 'reward shown on initial draw and on change');
  assert.ok(view.includes("'سبحان الله وبحمده': 100"), 'target auto-set to 100 for the hundred-times dhikr');
  assert.ok(view.includes('s.tasbih.target = targets[labelSelect.value]'));
  const state = defaultState();
  state.tasbih.label = longLabel;
  assert.equal(migrate(state).tasbih.label, longLabel, 'long label survives sanitization');
});


test('single adhan only: pending-arm cancel, guard, gesture stop (v1.4.9)', async () => {
  // Guard: second route cannot begin; user stop poisons the key;
  // explicit manual action may bypass the poison, never the lock.
  const guard = new AdhanGuard();
  const first = guard.begin('element', 'prayer:dhuhr:1');
  assert.ok(first);
  assert.equal(guard.begin('prearmed-adhan', 'prayer:dhuhr:1'), null,
    'no second adhan while one sounds');
  guard.stop('prayer:dhuhr:1');
  assert.equal(guard.isCurrent(first), false, 'stop invalidates tokens');
  assert.equal(guard.begin('prearmed-adhan', 'prayer:dhuhr:1'), null,
    'stopped prayer cannot restart');
  assert.ok(guard.begin('element', 'manual-adhan', { explicit: true }));
  guard.end();
  assert.equal(guard.isActive, false);

  // Gesture unlock: sheet taps (the stop button!) and taps while an
  // adhan sounds must never resume/prime audio.
  assert.equal(shouldUnlockAudioFromGesture({ inSheet: true }), false);
  assert.equal(shouldUnlockAudioFromGesture({ adhanActive: true }), false);
  assert.equal(shouldUnlockAudioFromGesture({}), true);

  class FakeCtx {
    constructor() {
      this.state = 'running'; this.currentTime = 100;
      this.sampleRate = 44100; this.destination = {}; this.sources = [];
      FakeCtx.last = this;
    }
    async resume() { this.state = 'running'; }
    createGain() {
      return { gain: { value: 1, setValueAtTime(v) { this.value = v; },
        linearRampToValueAtTime() {}, cancelScheduledValues() {} },
        connect: (n) => n, disconnect() {} };
    }
    createBufferSource() {
      const src = { buffer: null, loop: false, onended: null, startCalls: [],
        connect: (n) => n, disconnect() {},
        start(t = 0) { this.startCalls.push(t); }, stop() {} };
      this.sources.push(src);
      return src;
    }
    createBuffer(ch, len) {
      return { duration: 1, getChannelData: () => new Float32Array(len) };
    }
    decodeAudioData() { return Promise.resolve({ duration: 240 }); }
  }
  const fetchFn = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  const now = Date.now();

  // Pending arm cancelled by stop during decode never starts sound.
  let resolveDecode;
  class SlowDecodeCtx extends FakeCtx {
    decodeAudioData() {
      return new Promise((resolve) => { resolveDecode = resolve; });
    }
  }
  const pending = new PrearmedAudio({ AudioContextCtor: SlowDecodeCtx, fetchFn });
  const armPromise = pending.arm({
    key: 'adhan', file: 'assets/adhan.mp3', at: now + 60000,
  });
  await new Promise((r) => setTimeout(r, 10)); // decode in flight
  pending.stop('adhan'); // user stops before decode finishes
  resolveDecode({ duration: 240 });
  assert.equal(await armPromise, false, 'cancelled arm does not arm');
  assert.equal(pending.isArmed('adhan'), false);
  assert.equal(FakeCtx.last.sources.length, 0, 'no source ever started');

  // Both pre-armed slots carrying the adhan file: only one survives
  // becoming audible.
  const both = new PrearmedAudio({ AudioContextCtor: FakeCtx, fetchFn });
  assert.equal(await both.arm({
    key: 'alarm', file: 'assets/adhan.mp3', at: now, loop: true,
  }), true);
  assert.equal(await both.arm({
    key: 'adhan', file: 'assets/adhan.mp3', at: now, loop: false,
  }), true);
  both.checkAudible(now + 1000);
  const armedCount = ['alarm', 'adhan'].filter((k) => both.isArmed(k)).length;
  assert.equal(armedCount, 1, 'exactly one pre-armed adhan remains');
  both.stopAll();
  assert.equal(both.isArmed('alarm'), false);
  assert.equal(both.isArmed('adhan'), false);

  // Wiring: full-silence stop, guard checks, precached guard module.
  const [app, sw] = await Promise.all([
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
  ]);
  assert.ok(app.includes('stopAdhanEverywhere'));
  assert.ok(app.includes('silenceAdhanSources'));
  assert.ok(app.includes('shouldUnlockAudioFromGesture'));
  assert.ok(app.includes('adhanGuard.isStopped'));
  assert.ok(app.includes("prearmedAudio.stopAll()"));
  assert.ok(sw.includes("'./js/adhan-guard.js'"));
  assert.ok(sw.includes('zad-al-yawm-v36'));
  assert.ok(!app.includes('stop-audio-btn'), 'no floating stop button');
});

test('adhan on open: resume validation, priming, SW takeover (v1.4.10)', async () => {
  const t0 = 1_700_000_000_000;
  // No session / stale trigger / future trigger: invalid on resume.
  assert.equal(isAdhanSessionValidOnResume(null, t0), false);
  assert.equal(isAdhanSessionValidOnResume({ triggerAt: t0 - 82 * 60000 }, t0), false,
    'Dhuhr adhan resuming at 14:30 is killed');
  assert.equal(isAdhanSessionValidOnResume({ triggerAt: t0 + 60000 }, t0), false,
    'future trigger must not sound yet');
  // Current trigger and explicit foreground preview/test: valid.
  assert.equal(isAdhanSessionValidOnResume({ triggerAt: t0 - 60000 }, t0), true);
  assert.equal(isAdhanSessionValidOnResume(
    { triggerAt: t0 - 3600000, explicit: true }, t0), true);
  // Alarm-tone adhan uses its 5-minute tolerance.
  assert.equal(isAdhanSessionValidOnResume(
    { triggerAt: t0 - 4 * 60000, toleranceMs: 5 * 60000 }, t0), true);
  assert.equal(isAdhanSessionValidOnResume(
    { triggerAt: t0 - 6 * 60000, toleranceMs: 5 * 60000 }, t0), false);

  // SW takeover reload: only with prior controller, never during
  // sound, never in a loop.
  assert.equal(shouldReloadForServiceWorkerUpdate({
    hadController: true, updateReady: true, nowMs: t0,
  }), true);
  assert.equal(shouldReloadForServiceWorkerUpdate({
    hadController: false, updateReady: true, nowMs: t0,
  }), false, 'first install does not reload');
  assert.equal(shouldReloadForServiceWorkerUpdate({
    hadController: true, updateReady: true, audioActive: true, nowMs: t0,
  }), false, 'never reload over sounding adhan/alarm');
  assert.equal(shouldReloadForServiceWorkerUpdate({
    hadController: true, updateReady: true, lastReloadAt: t0 - 1000, nowMs: t0,
  }), false, 'no reload loop');

  // Pre-armed slot confirmed on time, then frozen: periodic prune
  // keeps it (foreground), resume prune cancels it.
  class FakeCtx {
    constructor() {
      this.state = 'running'; this.currentTime = 100;
      this.sampleRate = 44100; this.destination = {};
    }
    async resume() { this.state = 'running'; }
    createGain() {
      return { gain: { value: 1, setValueAtTime(v) { this.value = v; },
        linearRampToValueAtTime() {}, cancelScheduledValues() {} },
        connect: (n) => n, disconnect() {} };
    }
    createBufferSource() {
      return { buffer: null, loop: false, onended: null,
        connect: (n) => n, disconnect() {}, start() {}, stop() {} };
    }
    createBuffer(ch, len) {
      return { duration: 1, getChannelData: () => new Float32Array(len) };
    }
    decodeAudioData() { return Promise.resolve({ duration: 240 }); }
  }
  const fetchFn = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  let now = t0;
  const pre = new PrearmedAudio({
    AudioContextCtor: FakeCtx, fetchFn, nowFn: () => now,
  });
  const dhuhr = now + 60000;
  assert.equal(await pre.arm({ key: 'adhan', file: 'assets/adhan.mp3', at: dhuhr }), true);
  now = dhuhr + 30000;
  pre.checkAudible(); // confirmed on time
  assert.equal(pre.slotInfo('adhan').confirmedOnTime, true);
  now = dhuhr + 10 * 60000; // froze, reopened long after
  assert.deepEqual(pre.pruneStale(now), ['adhan'],
    'ended long ago: periodic prune also drops it');
  // Re-arm and confirm again, resume-prune inside the ended window.
  const asr = now + 60000;
  assert.equal(await pre.arm({ key: 'adhan', file: 'assets/adhan.mp3', at: asr }), true);
  now = asr + 30000;
  pre.checkAudible();
  now = asr + 3 * 60000; // past 2-min tolerance, still within duration
  assert.deepEqual(pre.pruneStale(now), [], 'foreground: kept playing');
  assert.deepEqual(pre.pruneStale(now, { onResume: true }), ['adhan'],
    'resume: frozen adhan cancelled despite on-time confirmation');
  assert.equal(pre.isArmed('adhan'), false);

  // Wiring: resume validation on every return path, priming never
  // unmutes, rogue element playback killed, SW reload once.
  const [app, sw] = await Promise.all([
    readFile(new URL('../js/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../sw.js', import.meta.url), 'utf8'),
  ]);
  assert.ok(app.includes('function validateAdhanOnResume'));
  assert.ok(app.includes('lastResumeAt = Date.now();'));
  assert.ok(app.includes("addEventListener('pageshow', catchUpAlarmChecks)"));
  assert.ok(app.includes('isAdhanSessionValidOnResume'));
  const prime = app.slice(app.indexOf('async function primeAdhanAudio'),
    app.indexOf('function nextEnabledAlarm'));
  assert.ok(!prime.includes('muted = false'),
    'priming can never unmute the element');
  assert.ok(prime.includes('adhanAudio.muted = true'));
  assert.ok(app.includes('stopAdhanEverywhere();'),
    'rogue/stale adhan silenced');
  assert.ok(app.includes("addEventListener('controllerchange'"));
  assert.ok(app.includes('shouldReloadForServiceWorkerUpdate'));
  assert.ok(sw.includes('zad-al-yawm-v36'));
  assert.ok(!app.includes('stop-audio-btn'), 'no floating stop button');
});


test('analytics: endpoint configured, allowlist only, opt-out respected', async () => {
  assert.equal(ANALYTICS_ENDPOINT, 'https://rafiq-analytics.omar-rafiq.workers.dev/event');
  assert.equal(sanitizeEvent('location', '21.4,39.8'), null);
  assert.equal(sanitizeEvent('tasbih', 'نص حر'), null);
  assert.deepEqual(sanitizeEvent('tasbih', 'سبحان الله', 33),
    { type: 'tasbih', label: 'سبحان الله', count: 33 });
  assert.deepEqual(sanitizeEvent('recitation_play', '36:Husary_Muallim_128kbps'),
    { type: 'recitation_play', label: '36:Husary_Muallim_128kbps', count: 1 });
  assert.equal(sanitizeEvent('surah_open', '115'), null);

  const sent = [];
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  const off = createAnalytics({
    endpoint: '', storage,
    fetchFn: async (...a) => { sent.push(a); return { ok: true }; },
  });
  off.start();
  off.track('app_open');
  await off.flush();
  assert.equal(sent.length, 0, 'no endpoint = no network');
  assert.equal(off.queueSize(), 0);

  let optedOut = false;
  const on = createAnalytics({
    endpoint: 'https://example.workers.dev/event', storage,
    appVersion: '1.4.12',
    isOptedOut: () => optedOut,
    fetchFn: async (url, opts) => { sent.push([url, opts]); return { ok: true }; },
  });
  on.track('tasbih', 'سبحان الله وبحمده', 60);
  on.track('tasbih', 'سبحان الله وبحمده', 40);
  on.track('app_open');
  assert.equal(on.queueSize(), 2, 'tasbih taps aggregate into one delta entry');
  await on.flush();
  const batch = JSON.parse(sent[0][1].body);
  assert.equal(batch.events.find((e) => e.type === 'tasbih').count, 100);
  assert.match(batch.deviceId, /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(batch.appVersion, '1.4.12');
  assert.equal(on.queueSize(), 0);

  optedOut = true;
  on.track('app_open');
  assert.equal(on.queueSize(), 0, 'opt-out stops queueing');
});
