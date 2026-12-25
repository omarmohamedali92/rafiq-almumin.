// Anonymous aggregate usage statistics (opt-out in «المزيد»).
//
// Privacy rules enforced here and again on the server:
//   * Only allowlisted event types/labels with small integer counts.
//   * No names, locations, free text, or anything typed by the user.
//   * The device id is a random value kept on the device; the server
//     stores only a daily-rotating salted hash of it.
//   * While ANALYTICS_ENDPOINT is empty this module makes NO network
//     calls at all and keeps no queue — instrumentation is inert until
//     the Cloudflare Worker is deployed and its URL is filled in.

export const ANALYTICS_ENDPOINT = 'https://rafiq-analytics.omar-rafiq.workers.dev/event';

const QUEUE_KEY = 'zad-al-yawm:analytics-queue';
const DEVICE_KEY = 'zad-al-yawm:analytics-device';
const SESSION_KEY = 'zad-al-yawm:analytics-open';
const MAX_QUEUE_ENTRIES = 50;
const FLUSH_INTERVAL_MS = 60 * 1000;

const DHIKR_LABELS = new Set([
  'سبحان الله', 'الحمد لله', 'الله أكبر', 'لا إله إلا الله', 'أستغفر الله',
  'سبحان الله وبحمده',
  'لا إله إلا الله وحده لا شريك له، له الملك وله الحمد، وهو على كل شيء قدير',
]);
const RECITER_IDS = new Set([
  'Alafasy_128kbps', 'Husary_128kbps', 'Husary_Muallim_128kbps',
  'Abdul_Basit_Murattal_192kbps', 'Minshawy_Murattal_128kbps', 'Fares_Abbad_64kbps',
]);

// Client-side mirror of the server allowlist, so nothing outside it is
// ever queued or sent. Returns a normalized {type,label,count} or null.
export function sanitizeEvent(type, label = '', count = 1) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) return null;
  switch (type) {
    case 'app_open':
    case 'alarm_created':
      return { type, label: '', count: Math.min(n, 5) };
    case 'tasbih':
      return DHIKR_LABELS.has(label) ? { type, label, count: Math.min(n, 5000) } : null;
    case 'surah_open': {
      const s = Number(label);
      return Number.isInteger(s) && s >= 1 && s <= 114
        ? { type, label: String(s), count: Math.min(n, 200) } : null;
    }
    case 'recitation_play': {
      const [surah, reciter] = String(label).split(':');
      const s = Number(surah);
      return Number.isInteger(s) && s >= 1 && s <= 114 && RECITER_IDS.has(reciter)
        ? { type, label: `${s}:${reciter}`, count: Math.min(n, 500) } : null;
    }
    case 'adhkar_complete':
      return label === 'morning' || label === 'evening'
        ? { type, label, count: Math.min(n, 10) } : null;
    default:
      return null;
  }
}

function randomId() {
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
  }
}

export function createAnalytics({
  endpoint = ANALYTICS_ENDPOINT,
  isOptedOut = () => false,
  storage = null,
  sessionStorageRef = null,
  fetchFn = null,
  beaconFn = null,
  setIntervalFn = null,
  addEventListenerFn = null,
  documentRef = null,
  appVersion = '',
} = {}) {
  const version = /^\d+\.\d+\.\d+$/.test(appVersion) ? appVersion : '';
  const enabled = () => Boolean(endpoint) && !isOptedOut();
  let queue = loadQueue();
  let timer = null;
  let flushing = false;

  function loadQueue() {
    if (!endpoint || !storage) return [];
    try {
      const parsed = JSON.parse(storage.getItem(QUEUE_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((e) => sanitizeEvent(e?.type, e?.label, e?.count))
        .filter(Boolean)
        .slice(-MAX_QUEUE_ENTRIES);
    } catch { return []; }
  }

  function saveQueue() {
    if (!storage) return;
    try {
      if (queue.length) storage.setItem(QUEUE_KEY, JSON.stringify(queue));
      else storage.removeItem(QUEUE_KEY);
    } catch { /* storage blocked/full: statistics are best-effort */ }
  }

  function deviceId() {
    try {
      let id = storage?.getItem(DEVICE_KEY);
      if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
        id = randomId();
        storage?.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch {
      return randomId();
    }
  }

  function track(type, label = '', count = 1) {
    try {
      if (!enabled()) return;
      const ev = sanitizeEvent(type, label, count);
      if (!ev) return;
      const existing = queue.find((e) => e.type === ev.type && e.label === ev.label);
      if (existing) {
        const merged = sanitizeEvent(ev.type, ev.label, existing.count + ev.count);
        existing.count = merged ? merged.count : existing.count;
      } else {
        queue.push(ev);
        if (queue.length > MAX_QUEUE_ENTRIES) queue = queue.slice(-MAX_QUEUE_ENTRIES);
      }
      saveQueue();
    } catch { /* never disturb the app for statistics */ }
  }

  function buildBatch() {
    return {
      deviceId: deviceId(), batchId: randomId(),
      ...(version ? { appVersion: version } : {}),
      events: queue,
    };
  }

  // Fire-and-forget. On failure the queue stays for the next flush;
  // the server dedupes by batchId if a retry ever double-sends.
  async function flush({ beacon = false } = {}) {
    try {
      if (!enabled() || !queue.length || flushing) return false;
      const batch = buildBatch();
      const body = JSON.stringify(batch);
      if (beacon && beaconFn) {
        // text/plain keeps it a CORS-simple request; the Worker parses
        // the JSON body regardless of content type.
        const sent = beaconFn(endpoint, new Blob([body], { type: 'text/plain' }));
        if (sent) { queue = []; saveQueue(); return true; }
        return false;
      }
      if (!fetchFn) return false;
      flushing = true;
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      });
      if (res?.ok) { queue = []; saveQueue(); return true; }
      return false;
    } catch {
      return false;
    } finally {
      flushing = false;
    }
  }

  function trackAppOpenOnce() {
    try {
      if (!enabled()) return;
      if (sessionStorageRef?.getItem(SESSION_KEY)) return;
      sessionStorageRef?.setItem(SESSION_KEY, '1');
      track('app_open', '', 1);
    } catch { /* ignore */ }
  }

  function start() {
    if (!endpoint) return; // inert until configured: no timers, no listeners
    trackAppOpenOnce();
    if (setIntervalFn && !timer) {
      timer = setIntervalFn(() => { flush(); }, FLUSH_INTERVAL_MS);
    }
    if (addEventListenerFn) {
      addEventListenerFn('pagehide', () => { flush({ beacon: true }); });
    }
    if (documentRef?.addEventListener) {
      documentRef.addEventListener('visibilitychange', () => {
        if (documentRef.visibilityState === 'hidden') flush({ beacon: true });
      });
    }
    // Send anything queued from a previous offline session.
    flush();
  }

  function clear() {
    queue = [];
    saveQueue();
  }

  return { track, flush, start, clear, enabled, queueSize: () => queue.length };
}

// App-wide singleton, wired in app.js with the store's opt-out setting.
let singleton = null;

export function initAnalytics(store, appVersion = '') {
  singleton = createAnalytics({
    appVersion,
    isOptedOut: () => store?.state?.settings?.analyticsOptOut === true,
    storage: safeStorage('localStorage'),
    sessionStorageRef: safeStorage('sessionStorage'),
    fetchFn: typeof fetch === 'function' ? fetch.bind(globalThis) : null,
    beaconFn: typeof navigator !== 'undefined' && navigator.sendBeacon
      ? navigator.sendBeacon.bind(navigator) : null,
    setIntervalFn: (fn, ms) => setInterval(fn, ms),
    addEventListenerFn: (name, fn) => window.addEventListener(name, fn),
    documentRef: typeof document !== 'undefined' ? document : null,
  });
  singleton.start();
  return singleton;
}

function safeStorage(name) {
  try { return globalThis[name] || null; } catch { return null; }
}

export function trackEvent(type, label = '', count = 1) {
  singleton?.track(type, label, count);
}

export function clearAnalyticsQueue() {
  singleton?.clear();
}
