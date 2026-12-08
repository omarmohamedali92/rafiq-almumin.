// Prayer-time and qibla calculations, isolated from the UI.
// Engine: adhan-js (Batoul Apps, MIT) vendored in vendor/adhan.umd.min.js.
// adhan returns absolute instants derived from coordinates + civil date, so
// results are correct for a city in any time zone; display formatting uses
// the city's zone (see time.js).

import { addDaysToKey, parseDateKey } from './time.js';

export const PRAYERS = [
  { id: 'fajr', name: 'الفجر' },
  { id: 'sunrise', name: 'الشروق' },
  { id: 'dhuhr', name: 'الظهر' },
  { id: 'asr', name: 'العصر' },
  { id: 'maghrib', name: 'المغرب' },
  { id: 'isha', name: 'العشاء' },
];

// Sunrise is shown in the table but never counts as the "next prayer".
export const COUNTDOWN_PRAYERS = PRAYERS.filter((p) => p.id !== 'sunrise');

export const METHODS = [
  { id: 'UmmAlQura', name: 'أم القرى (السعودية)' },
  { id: 'MuslimWorldLeague', name: 'رابطة العالم الإسلامي' },
  { id: 'Egyptian', name: 'الهيئة المصرية العامة للمساحة' },
  { id: 'Karachi', name: 'جامعة العلوم الإسلامية – كراتشي' },
  { id: 'Dubai', name: 'دبي' },
  { id: 'Kuwait', name: 'الكويت' },
  { id: 'Qatar', name: 'قطر' },
  { id: 'Turkey', name: 'الشؤون الدينية التركية' },
  { id: 'NorthAmerica', name: 'أمريكا الشمالية (ISNA)' },
  { id: 'MoonsightingCommittee', name: 'لجنة رؤية الهلال' },
  { id: 'Singapore', name: 'سنغافورة' },
  { id: 'Tehran', name: 'طهران' },
];

export function createPrayerEngine(adhan) {
  if (!adhan?.PrayerTimes) throw new Error('adhan library not loaded');

  function paramsFor(settings) {
    const factory = (settings.method !== 'Other' && adhan.CalculationMethod[settings.method]) || adhan.CalculationMethod.MuslimWorldLeague;
    const params = factory();
    params.madhab = settings.madhab === 'hanafi' ? adhan.Madhab.Hanafi : adhan.Madhab.Shafi;
    // Without this, polar day/night yields Invalid Dates and crashes views.
    if (adhan.PolarCircleResolution?.AqrabYaum) {
      params.polarCircleResolution = adhan.PolarCircleResolution.AqrabYaum;
    }
    params.adjustments = { ...settings.adjustments };
    return params;
  }

  // Times for one civil date ('YYYY-MM-DD' in the city's zone).
  // Returns { fajr: Date, sunrise: Date, ... } as absolute instants.
  function timesForDate(settings, dateKey) {
    const { year, month, day } = parseDateKey(dateKey);
    // Noon local construction: adhan reads the civil Y/M/D components.
    const civil = new Date(year, month - 1, day, 12, 0, 0);
    const coords = new adhan.Coordinates(settings.city.lat, settings.city.lon);
    const times = new adhan.PrayerTimes(coords, civil, paramsFor(settings));
    const out = {};
    for (const { id } of PRAYERS) out[id] = times[id];
    return out;
  }

  // Next countdown prayer at instant `now`, given today's date key in the
  // city zone. After Isha this rolls to tomorrow's Fajr.
  function candidates(settings, todayKey) {
    // Yesterday included: in high-latitude summers Isha can fall after
    // midnight, so yesterday's Isha may still be the next/current prayer.
    const out = [];
    for (const offset of [-1, 0, 1]) {
      const key = addDaysToKey(todayKey, offset);
      const times = timesForDate(settings, key);
      for (const { id, name } of COUNTDOWN_PRAYERS) {
        if (Number.isFinite(times[id]?.getTime())) {
          out.push({ id, name, at: times[id], dateKey: key });
        }
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }

  function nextPrayer(settings, todayKey, now = new Date()) {
    return candidates(settings, todayKey).find((p) => p.at > now);
  }

  // Most recent countdown prayer that has entered (for highlighting).
  function currentPrayer(settings, todayKey, now = new Date()) {
    let current = null;
    for (const p of candidates(settings, todayKey)) {
      if (p.at <= now) current = p;
    }
    return current;
  }

  function monthTable(settings, year, month) {
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const rows = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      rows.push({ dateKey: key, times: timesForDate(settings, key) });
    }
    return rows;
  }

  // Qibla bearing in degrees clockwise from true north.
  function qiblaBearing(lat, lon) {
    return adhan.Qibla(new adhan.Coordinates(lat, lon));
  }

  return { timesForDate, nextPrayer, currentPrayer, monthTable, qiblaBearing };
}

// Great-circle initial bearing, used as an independent cross-check in tests.
export function qiblaBearingFormula(lat, lon) {
  const kaabaLat = 21.422487;
  const kaabaLon = 39.826206;
  const rad = Math.PI / 180;
  const dLon = (kaabaLon - lon) * rad;
  const y = Math.sin(dLon);
  const x =
    Math.cos(lat * rad) * Math.tan(kaabaLat * rad) -
    Math.sin(lat * rad) * Math.cos(dLon);
  return ((Math.atan2(y, x) / rad) + 360) % 360;
}
