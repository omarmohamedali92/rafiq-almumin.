// Current-location resolution and compass-heading helpers.
//
// Location is requested only from explicit button handlers in the UI.
// Coordinates are sent to BigDataCloud only after that press, to label the
// place in Arabic; if that fails, the actual coordinates are still used and
// only the displayed name falls back to the nearest known city.

import { nearestCity, suggestedMethodForCountry } from './store.js';

export function normalizeDegrees(value) {
  return ((value % 360) + 360) % 360;
}

// Signed smallest turn from the phone heading to the qibla bearing:
// positive means turn right (clockwise), negative means turn left.
export function headingDifference(bearing, heading) {
  return ((bearing - heading + 540) % 360) - 180;
}

// Where the Kaaba marker sits on the qibla dial for a given phone heading,
// as percentages of the dial, plus the needle rotation that points from the
// dial center to that marker. The angle is the signed smallest turn, so it
// wraps cleanly across 0/360 (bearing 10 with heading 350 is +20, not -340).
export function qiblaMarkerPosition(bearing, heading, radius = 38) {
  const angle = headingDifference(bearing, heading);
  const rad = (angle * Math.PI) / 180;
  return {
    angle,
    left: 50 + radius * Math.sin(rad),
    top: 50 - radius * Math.cos(rad),
  };
}

// Circular exponential smoothing: stable around 0/360 without the lag of a
// long moving average. `factor` is the weight of the newest reading.
export function smoothHeading(previous, next, factor = 0.25) {
  if (!Number.isFinite(previous)) return normalizeDegrees(next);
  const delta = headingDifference(next, previous);
  return normalizeDegrees(previous + delta * factor);
}

// screen.orientation.angle is 0/90/180/270. Convert it to the signed
// window.orientation convention (-90/0/90/180) used to compensate the
// direction of the top of the visible screen in landscape.
export function screenOrientationCompensation(angle) {
  if (!Number.isFinite(angle)) return 0;
  const normalized = normalizeDegrees(angle);
  return normalized > 180 ? normalized - 360 : normalized;
}

export function currentScreenOrientationAngle(win = globalThis.window) {
  const angle = win?.screen?.orientation?.angle;
  if (Number.isFinite(angle)) return angle;
  // Legacy iOS/Android: window.orientation is already -90/0/90/180.
  if (Number.isFinite(win?.orientation)) return win.orientation;
  return 0;
}

// Returns the heading of the top of the visible screen, clockwise from
// north, or null when the event has no trustworthy absolute heading.
// iOS exposes webkitCompassHeading; Android absolute events expose alpha,
// where heading = 360 - alpha. Non-absolute alpha is deliberately ignored:
// it is relative to an arbitrary start direction and can point anywhere.
export function compassHeadingFromEvent(event, screenAngle = 0) {
  let heading = null;
  if (Number.isFinite(event?.webkitCompassHeading)) {
    heading = event.webkitCompassHeading;
  } else if (event?.absolute && Number.isFinite(event.alpha)) {
    heading = 360 - event.alpha;
  }
  if (heading === null) return null;
  return normalizeDegrees(heading + screenOrientationCompensation(screenAngle));
}

export function geolocationErrorMessage(error) {
  if (error?.code === 1) {
    return 'تم رفض إذن الموقع. فعّله من إعدادات المتصفح أو النظام ثم أعد المحاولة، أو استخدم زاوية القبلة اليدوية من المدينة المحفوظة.';
  }
  if (error?.code === 3) {
    return 'انتهت مهلة تحديد الموقع. أعد المحاولة في مكان مفتوح، أو استخدم زاوية القبلة اليدوية من المدينة المحفوظة.';
  }
  return 'تعذّر تحديد الموقع الآن. أعد المحاولة، أو استخدم زاوية القبلة اليدوية من المدينة المحفوظة.';
}

export function placeLabel(city) {
  return `${city.name}${city.country ? `، ${city.country}` : ''}`;
}

// Human-readable provenance for the coordinates currently in use, so a
// saved/default city is never silently mistaken for the user's real place.
export function citySourceDescription(city) {
  if (city.source === 'geolocation') {
    return {
      isCurrentLocation: true,
      text: `المصدر: موقعك الحالي المحفوظ — ${placeLabel(city)} (${city.lat}, ${city.lon}).`,
    };
  }
  if (city.source === 'geolocation-nearest') {
    return {
      isCurrentLocation: true,
      text: `المصدر: إحداثيات موقعك الحالي المحفوظة (${city.lat}, ${city.lon})، واسم ${placeLabel(city)} هو أقرب مدينة معروفة تقريبًا.`,
    };
  }
  if (city.source === 'manual') {
    return {
      isCurrentLocation: false,
      text: `المصدر: إحداثيات يدوية محفوظة — ${placeLabel(city)} (${city.lat}, ${city.lon}). إن لم تكن في هذا المكان الآن فاضغط «استخدم موقعي الحالي».`,
    };
  }
  return {
    isCurrentLocation: false,
    text: `المصدر: مدينة محفوظة — ${placeLabel(city)} (${city.lat}, ${city.lon})، وليست موقعك الحالي بالضرورة. إن لم تكن فيها الآن فالقبلة ستختلف؛ اضغط «استخدم موقعي الحالي».`,
  };
}

// Resolve the device's current position into the same city object shape the
// city settings save. Throws the GeolocationPositionError on denial/timeout
// so callers can show geolocationErrorMessage().
export async function resolveCurrentPlace({
  geolocation = globalThis.navigator?.geolocation,
  fetchFn = globalThis.fetch,
  fallbackTz,
  onCoordinates,
} = {}) {
  if (!geolocation) {
    const error = new Error('geolocation unsupported');
    error.code = 2;
    throw error;
  }
  const position = await new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 60000,
    });
  });

  const lat = Math.round(position.coords.latitude * 10000) / 10000;
  const lon = Math.round(position.coords.longitude * 10000) / 10000;
  const accuracy = Number.isFinite(position.coords.accuracy)
    ? Math.round(position.coords.accuracy)
    : null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || fallbackTz;
  onCoordinates?.({ lat, lon, accuracy });

  let place = null;
  const controller = new AbortController();
  // The timeout must cover reading the body too, not just the headers,
  // or a stalled response leaves the location button hanging forever.
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const url = 'https://api.bigdatacloud.net/data/reverse-geocode-client' +
      `?latitude=${lat}&longitude=${lon}&localityLanguage=ar`;
    const response = await fetchFn(url, { signal: controller.signal });
    if (response.ok) {
      const data = await response.json();
      const name = data.city || data.locality || data.principalSubdivision;
      if (name) {
        place = {
          id: 'geolocation',
          name,
          country: data.countryName || '',
          countryCode: (data.countryCode || '').toUpperCase(),
        };
      }
    }
  } catch {
    place = null; // offline / timeout / service error -> fallback below
  } finally {
    clearTimeout(timer);
  }

  if (place) {
    return {
      city: { ...place, lat, lon, tz, approximate: false, accuracy },
      source: 'geolocation',
      // Unlisted country: neutral default instead of silently keeping a
      // previous country's method (e.g. UmmAlQura's Maghrib+90 Isha).
      method: suggestedMethodForCountry(place.countryCode) || 'MuslimWorldLeague',
      accuracy,
    };
  }
  const nearest = nearestCity(lat, lon);
  return {
    city: {
      id: 'geolocation',
      name: nearest.name,
      country: nearest.country,
      countryCode: nearest.countryCode,
      lat, lon, tz,
      approximate: true,
      accuracy,
    },
    source: 'geolocation-nearest',
    method: nearest.method,
    accuracy,
  };
}
