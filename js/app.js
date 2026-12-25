import { Store } from './store.js';
import { createPrayerEngine, COUNTDOWN_PRAYERS } from './prayer.js';
import { dateKeyInTz, msUntilMidnightInTz, formatTimeInTz, formatClockTime, addDaysToKey } from './time.js';
import { dueAlarmOccurrence, nextAlarmOccurrence, snoozeTime, ALARM_TONES } from './alarms.js';
import { TonePlayer, TONE_FILES } from './tones.js';
import { stopCounterSound } from './counter-sound.js';
import { BackgroundKeepAlive, shouldRunBackgroundKeepAlive } from './background-audio.js';
import {
  PrearmedAudio, ALARM_ARM_WINDOW_MS, PRAYER_ARM_WINDOW_MS, shouldArmAt,
  ADHAN_LATE_TOLERANCE_MS, isTooLateToSound,
} from './prearmed-audio.js';
import { el, toast, openSheet } from './ui.js';
import { renderToday } from './views/today.js';
import {
  renderPrayer, renderMonth, renderQibla, renderCitySettings, renderPrayerSettings,
  renderAlertsSettings,
} from './views/prayer.js';
import { renderAlarms } from './views/alarms.js';
import {
  renderAdhkarHome, renderAdhkarCategory, renderFavorites, renderTasbih,
} from './views/adhkar.js';
import { renderQuranHome, renderQuranReader } from './views/quran.js';
import {
  renderMore, renderCalendar, renderAppearance, renderInstall, renderData, renderSources,
} from './views/more.js';

window.__zadBooted = true;
const store = new Store();
let lastSaveErrorToast = 0;
store.onSaveError = () => {
  if (Date.now() - lastSaveErrorToast < 30000) return;
  lastSaveErrorToast = Date.now();
  toast('تعذّر حفظ البيانات على الجهاز (التخزين ممتلئ أو محظور). صدّر نسخة احتياطية من «المزيد».');
};
const engine = createPrayerEngine(window.adhan);

const TABS = [
  { id: 'today', name: 'اليوم', icon: '🏠', route: '#/today' },
  { id: 'prayer', name: 'الصلاة', icon: '🕌', route: '#/prayer' },
  { id: 'adhkar', name: 'الأذكار', icon: '📿', route: '#/adhkar' },
  { id: 'quran', name: 'القرآن', icon: '📖', route: '#/quran' },
  { id: 'more', name: 'المزيد', icon: '⋯', route: '#/more' },
];

const viewRoot = document.getElementById('view');
const tabBar = document.getElementById('tab-bar');
const scrollPositions = new Map();
let cleanups = [];
let currentRoute = '';

const adhanAudio = new Audio('assets/adhan.mp3');
adhanAudio.preload = 'auto';
let adhanPrimed = false;
let intentionalAdhanPause = false;
let swRegistration = null;
let alarmSoundCapTimer = null;

// ---- Audio-source registry ----
// Every long sound source (adhan, alarm tones/previews, Quran
// recitation) registers a stop function here while it plays, so the
// background keep-alive can pause around real audio and stopAllAudio
// can silence everything. Each sound keeps its own in-context stop
// button; there is no floating stop button (removed at Omar's request).
const activeAudioSources = new Map(); // id -> { label, stop }

// Opt-in background keep-alive (see background-audio.js): a near-silent
// loop that keeps an audio session alive while an ordinary alarm is
// pending, so iOS is less likely to freeze timers in the background.
// It is NOT an active audio source (no stop button for silence alone);
// it pauses whenever real audio plays and resumes afterwards.
let keepAliveSuppressed = false;
const backgroundKeepAlive = new BackgroundKeepAlive({
  onExternalStop: () => { keepAliveSuppressed = true; },
});

// Pre-armed WebAudio (see prearmed-audio.js): the alarm tone loops
// silently and the adhan is scheduled before the event, so at fire
// time only the gain is raised — no new play()/start() in the
// background, which iOS was rejecting.
let armedPrayerAlert = null; // prayer the adhan slot is armed for
let adhanSheetClose = null;
let adhanSheetKey = null;
const prearmedAudio = new PrearmedAudio({
  onEnded: (key) => {
    if (key === 'adhan') {
      armedPrayerAlert = null;
      closeAdhanSheet();
      unregisterAudioSource('adhan');
      syncBackgroundKeepAlive();
    }
  },
  // The scheduled adhan/alarm can become audible without any JS
  // fire-time handler (that is the point of pre-arming), so the
  // stop control is shown from here too — never sound with no way
  // to stop it, and no floating stop button.
  onAudible: (key) => {
    if (key === 'adhan') {
      registerAudioSource('adhan', 'الأذان', () => {
        prearmedAudio.stop('adhan');
        unregisterAudioSource('adhan');
      });
      if (armedPrayerAlert) {
        showAdhanStopSheet(armedPrayerAlert,
          store.state.settings.alerts.minutesBefore);
      }
    } else if (key === 'alarm' && !ringingAlarmId) {
      checkOrdinaryAlarms(); // shows the ringing sheet with stop/snooze
    }
  },
});

function closeAdhanSheet() {
  const close = adhanSheetClose;
  adhanSheetClose = null;
  adhanSheetKey = null;
  close?.();
}

// In-context stop control whenever the adhan is audible.
function showAdhanStopSheet(prayer, minutesBefore, isTest = false) {
  const key = isTest ? 'test' : `${prayer.id || prayer.name}:${prayer.at?.getTime?.()}`;
  if (adhanSheetKey === key && adhanSheetClose) return;
  closeAdhanSheet();
  const settings = store.state.settings;
  const title = isTest
    ? '🔔 تجربة تنبيه الصلاة'
    : minutesBefore > 0
      ? `تبقّى ${Math.max(1, Math.ceil((prayer.at - Date.now()) / 60000))} دقائق على ${prayer.name}`
      : `حان وقت ${prayer.name}`;
  const body = `${prayer.name} — ${formatTimeInTz(settings.city.tz, prayer.at)} في ${settings.city.name}`;
  const { close } = openSheet(title, [
    el('p', { class: 'center', text: body }),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn', type: 'button', text: 'إيقاف الصوت وإغلاق',
        onclick: () => { stopAllAudio(); closeAdhanSheet(); },
      }),
    ]),
  ], { onClose: () => {
    if (adhanSheetKey === key) { adhanSheetClose = null; adhanSheetKey = null; }
  } });
  adhanSheetClose = close;
  adhanSheetKey = key;
}

function nextPrayerAlert() {
  const settings = store.state.settings;
  const alerts = settings.alerts;
  if (!alerts?.enabled || !alerts.sound) return null;
  const now = Date.now();
  const todayKey = dateKeyInTz(settings.city.tz, new Date(now));
  let best = null;
  for (const offset of [-1, 0, 1, 2]) {
    const dateKey = addDaysToKey(todayKey, offset);
    const times = engine.timesForDate(settings, dateKey);
    for (const { id, name } of COUNTDOWN_PRAYERS) {
      if (!alerts.prayers[id]) continue;
      const at = times[id];
      if (!Number.isFinite(at?.getTime())) continue;
      const trigger = at.getTime() - alerts.minutesBefore * 60000;
      if (trigger > now && (!best || trigger < best.trigger)) {
        best = { id, name, at, trigger };
      }
    }
  }
  return best;
}

async function syncPrearmedAudio({ fromGesture = false } = {}) {
  // Cancel any slot whose time passed while iOS froze the audio
  // clock, BEFORE anything resumes the context and makes it audible.
  prearmedAudio.pruneStale();
  if (fromGesture) await prearmedAudio.unlock();
  prearmedAudio.checkAudible();
  const settings = store.state.settings;
  if (!settings.alarmBackgroundMode || keepAliveSuppressed) {
    if (!prearmedAudio.isAudible('alarm')) prearmedAudio.stop('alarm');
    if (!prearmedAudio.isAudible('adhan')) {
      prearmedAudio.stop('adhan');
      armedPrayerAlert = null;
    }
    return;
  }
  const now = Date.now();
  const volume = settings.alarmVolume;
  if (!ringingAlarmId && !prearmedAudio.isAudible('alarm')) {
    const next = nextEnabledAlarm();
    if (next && shouldArmAt(next.at.getTime(), now, ALARM_ARM_WINDOW_MS)) {
      const file = next.alarm.tone === 'adhan'
        ? 'assets/adhan.mp3' : TONE_FILES[next.alarm.tone];
      if (file) {
        prearmedAudio.arm({
          key: 'alarm', file, at: next.at.getTime(), loop: true, volume,
        });
      }
    } else {
      prearmedAudio.stop('alarm');
    }
  }
  if (!prearmedAudio.isAudible('adhan')) {
    const prayer = nextPrayerAlert();
    if (prayer && shouldArmAt(prayer.trigger, now, PRAYER_ARM_WINDOW_MS)) {
      armedPrayerAlert = prayer;
      prearmedAudio.arm({
        key: 'adhan', file: 'assets/adhan.mp3',
        at: prayer.trigger, loop: false, volume,
      });
    } else {
      prearmedAudio.stop('adhan');
      armedPrayerAlert = null;
    }
  }
}

function backgroundSoundReadiness() {
  const settings = store.state.settings;
  if (!settings.alarmBackgroundMode) {
    return 'صوت الخلفية: غير مفعّل — فعّل «وضع عمل المنبه في الخلفية»';
  }
  if (prearmedAudio.isReady('alarm') || prearmedAudio.isReady('adhan')) {
    return 'صوت الخلفية: جاهز ✓';
  }
  const now = Date.now();
  const next = nextEnabledAlarm();
  const prayer = nextPrayerAlert();
  const soon = (next && shouldArmAt(next.at.getTime(), now, ALARM_ARM_WINDOW_MS)) ||
    (prayer && shouldArmAt(prayer.trigger, now, PRAYER_ARM_WINDOW_MS));
  if (soon) return 'صوت الخلفية: غير جاهز — افتح التطبيق ودوس أي زر';
  if (next || prayer) return 'صوت الخلفية: سيُجهَّز تلقائيًا قبل الموعد';
  return 'صوت الخلفية: لا يوجد منبه أو أذان قادم';
}

function syncBackgroundKeepAlive({ fromGesture = false } = {}) {
  if (fromGesture) keepAliveSuppressed = false;
  if (ringingAlarmId || prearmedAudio.isAudible('alarm') ||
      prearmedAudio.isAudible('adhan')) {
    // Never let the 2-hour window logic stop the session while an alarm
    // is ringing: at fire time the next occurrence is already tomorrow,
    // so shouldRun would say false and kill the live audio session
    // (and the tone ringing through it) seconds after it started.
    if (backgroundKeepAlive.desired && !keepAliveSuppressed) {
      backgroundKeepAlive.resume();
    }
    syncPrearmedAudio({ fromGesture });
    return backgroundKeepAlive.playing;
  }
  const should = !keepAliveSuppressed && shouldRunBackgroundKeepAlive(
    store.state.settings, store.state.alarms, Date.now(),
    nextPrayerAlert()?.trigger ?? null,
  );
  if (!should) {
    if (backgroundKeepAlive.desired) backgroundKeepAlive.stop();
    syncPrearmedAudio({ fromGesture });
    return false;
  }
  backgroundKeepAlive.desired = true;
  // While an ordinary alarm is ringing the near-silent loop stays
  // running underneath it: pausing it at fire time can collapse the
  // iOS audio session and get the tone's play() rejected (Omar's
  // background test: notification arrived, no sound at all).
  if (activeAudioSources.size && !ringingAlarmId &&
      !prearmedAudio.isAudible('adhan')) {
    backgroundKeepAlive.suspend();
    syncPrearmedAudio({ fromGesture });
    return false;
  }
  const resumed = backgroundKeepAlive.resume();
  syncPrearmedAudio({ fromGesture });
  return resumed;
}

function setupMediaSession(label, stop) {
  try {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: label, artist: 'رفيق المؤمن',
    });
    navigator.mediaSession.playbackState = 'playing';
    const onStop = () => { stop(); clearMediaSession(); };
    navigator.mediaSession.setActionHandler('pause', onStop);
    navigator.mediaSession.setActionHandler('stop', onStop);
    // Never auto-resume an adhan/alarm the user stopped.
    navigator.mediaSession.setActionHandler('play', () => {});
  } catch { /* unsupported browser */ }
}
function clearMediaSession() {
  try {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = 'none';
    navigator.mediaSession.metadata = null;
    for (const action of ['pause', 'stop', 'play']) {
      navigator.mediaSession.setActionHandler(action, null);
    }
  } catch { /* unsupported browser */ }
}

function registerAudioSource(id, label, stop) {
  activeAudioSources.set(id, { label, stop });
  if (id === 'adhan' || id === 'tone') setupMediaSession(label, stop);
  // Alarm tone/adhan registration must not suspend the keep-alive
  // before the tone is confirmed playing (see above).
  if (!((ringingAlarmId && (id === 'tone' || id === 'adhan')) ||
        (id === 'adhan' && prearmedAudio.isAudible('adhan')))) {
    backgroundKeepAlive.suspend();
  }
  return () => unregisterAudioSource(id);
}
function unregisterAudioSource(id) {
  if (activeAudioSources.delete(id)) {
    if (!activeAudioSources.has('adhan') && !activeAudioSources.has('tone')) {
      clearMediaSession();
    }
    if (!activeAudioSources.size) syncBackgroundKeepAlive();
  }
}

function stopAllAudio() {
  if (ringingAlarmState) {
    ringingAlarmState.soundMutedByUser = true;
    ringingAlarmState.startGeneration += 1;
  }
  keepAliveSuppressed = true;
  prearmedAudio.stopAll();
  backgroundKeepAlive.stop();
  const sources = [...activeAudioSources.values()];
  activeAudioSources.clear();
  for (const { stop } of sources) {
    try { stop(); } catch { /* already stopped */ }
  }
  stopAllAlarmSound();
  stopCounterSound();
  document.querySelectorAll('audio').forEach((node) => {
    try { node.pause(); } catch { /* ignore */ }
  });
  try { navigator.vibrate?.(0); } catch { /* unsupported */ }
}
const tonePlayer = new TonePlayer({
  onStateChange: (playing) => {
    if (playing) registerAudioSource('tone', 'نغمة المنبه', () => tonePlayer.stop());
    else unregisterAudioSource('tone');
  },
  onFailure: () => {
    // Autoplay was blocked and even the generated fallback could not
    // start (no user gesture unlocked audio yet). The ringing sheet's
    // «تشغيل الصوت الآن» button is a gesture, so tapping it will ring.
    if (document.visibilityState === 'visible') {
      toast('تعذّر تشغيل صوت المنبه تلقائيًا — اضغط «تشغيل الصوت الآن»');
    }
    vibrateDevice(true);
  },
});

// iPhone Safari/PWA only allows sound from an element/context that was
// played during a user gesture; an alarm firing later is not a gesture.
// Prime (muted) on gestures so the later ring is allowed. See tones.js.
async function primeAdhanAudio() {
  if (adhanPrimed || !adhanAudio.paused) return;
  try {
    adhanAudio.muted = true;
    adhanAudio.volume = 0;
    await adhanAudio.play();
    intentionalAdhanPause = true;
    adhanAudio.pause();
    adhanAudio.currentTime = 0;
    adhanPrimed = true;
  } catch { /* will retry on the next gesture */ } finally {
    adhanAudio.muted = false;
  }
}

function nextEnabledAlarm() {
  const now = new Date();
  let best = null;
  for (const alarm of store.state.alarms) {
    const at = nextAlarmOccurrence(alarm, now);
    if (at && (!best || at < best.at)) best = { alarm, at };
  }
  return best;
}

function primeAlarmAudio(toneId) {
  if (toneId === 'adhan') { primeAdhanAudio(); return; }
  if (toneId) tonePlayer.prime(toneId);
}

function unlockAudioFromGesture(event) {
  // Safety net: a tap/keypress while an alarm sheet is ringing but its
  // sound never started (blocked in the background) retries the sound
  // from this gesture. Taps on the sheet's own buttons are excluded —
  // stop/snooze must not start the sound first, and «تشغيل الصوت الآن»
  // starts it itself.
  const inRingingSheet = event?.target?.closest?.('.sheet, .sheet-backdrop');
  if (ringingAlarmId && !inRingingSheet && event?.key !== 'Escape') {
    if (retryRingingAlarmSound()) return;
  }
  syncBackgroundKeepAlive({ fromGesture: true });
  if (activeAudioSources.size) return; // never disturb playing audio
  const next = nextEnabledAlarm();
  if (next) primeAlarmAudio(next.alarm.tone);
  const alerts = store.state.settings.alerts;
  if (alerts?.enabled && alerts.sound) primeAdhanAudio();
}
window.addEventListener('pointerdown', unlockAudioFromGesture, { passive: true });
window.addEventListener('keydown', unlockAudioFromGesture);
for (const eventName of ['play', 'playing']) {
  adhanAudio.addEventListener(eventName, () =>
    registerAudioSource('adhan', 'الأذان', () => ctx.stopAdhan()));
}
adhanAudio.addEventListener('pause', () => {
  if (intentionalAdhanPause) {
    intentionalAdhanPause = false;
    unregisterAudioSource('adhan');
    return;
  }
  if (adhanAudio.ended || adhanAudio.muted) {
    unregisterAudioSource('adhan');
    return;
  }
  // Paused/interrupted from outside the app (system controls,
  // another app, a call): treat as the user stopping the adhan.
  // Do not resume or restart it.
  ctx.stopAdhan();
  closeAdhanSheet();
});
for (const eventName of ['ended', 'error']) {
  adhanAudio.addEventListener(eventName, () => unregisterAudioSource('adhan'));
}

function stopAllAlarmSound() {
  prearmedAudio.stop('alarm');
  backgroundKeepAlive.stopTone();
  tonePlayer.stop();
  intentionalAdhanPause = true;
  adhanAudio.pause();
  adhanAudio.currentTime = 0;
  adhanAudio.loop = false;
  clearTimeout(alarmSoundCapTimer);
  unregisterAudioSource('tone');
  unregisterAudioSource('adhan');
}

const ctx = {
  store,
  engine,
  go(route) {
    if (location.hash === route) render();
    else location.hash = route;
  },
  rerender: () => render(true),
  onCleanup(fn) { cleanups.push(fn); },
  applyTheme,
  registerAudioSource,
  unregisterAudioSource,
  stopAllAudio,
  backgroundSoundReadiness,
  syncPrearmedAudio,
  playAdhan(manual = false, fallback = false) {
    prearmedAudio.stop('adhan');
    armedPrayerAlert = null;
    unregisterAudioSource('adhan');
    adhanAudio.muted = false;
    adhanAudio.volume = Math.min(1, store.state.settings.alarmVolume || 1);
    adhanAudio.currentTime = 0;
    adhanAudio.play().then(
      () => {
        adhanPrimed = true;
        if (manual) toast('يُشغَّل صوت الأذان للتجربة');
      },
      () => {
        if (fallback) {
          tonePlayer.playFallback({ volume: store.state.settings.alarmVolume });
        } else {
          toast('تعذّر تشغيل الصوت. تفاعل مع الصفحة أولًا ثم أعد المحاولة.');
        }
      },
    );
  },
  primeAlarmAudio,
  syncBackgroundKeepAlive,
  stopAdhan() {
    prearmedAudio.stop('adhan');
    armedPrayerAlert = null;
    unregisterAudioSource('adhan');
    intentionalAdhanPause = true;
    adhanAudio.pause();
    adhanAudio.currentTime = 0;
    adhanAudio.loop = false;
    closeAdhanSheet();
  },
  previewTone(toneId) {
    stopAllAlarmSound();
    if (toneId === 'adhan') { ctx.playAdhan(true); return; }
    if (!tonePlayer.play(toneId, { volume: store.state.settings.alarmVolume })) {
      toast('تعذّر تشغيل النغمة على هذا الجهاز');
    }
  },
  stopTone() { stopAllAlarmSound(); },
  testPrayerAlert() { firePrayerAlert({ name: 'تجربة تنبيه', at: new Date() }, 0, true); },
};

function applyTheme() {
  const theme = store.state.settings.theme;
  const dark =
    theme === 'dark' ||
    (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.setProperty('--font-scale', store.state.settings.fontScale);
  const btn = document.getElementById('theme-btn');
  btn.textContent = dark ? '☀️' : '🌙';
  btn.setAttribute('aria-label', dark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن');
}

document.getElementById('theme-btn').addEventListener('click', () => {
  const order = ['system', 'light', 'dark'];
  const current = store.state.settings.theme;
  const next = order[(order.indexOf(current) + 1) % order.length];
  store.update((s) => { s.settings.theme = next; });
  applyTheme();
  toast(next === 'system' ? 'المظهر: حسب النظام' : next === 'light' ? 'المظهر: فاتح' : 'المظهر: داكن');
});
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

function tabForRoute(route) {
  if (route.startsWith('#/prayer') || route.startsWith('#/qibla') ||
      route.startsWith('#/month') || route.startsWith('#/settings/city') ||
      route.startsWith('#/settings/prayer') || route.startsWith('#/settings/alerts') ||
      route.startsWith('#/alarms')) return 'prayer';
  if (route.startsWith('#/adhkar') || route.startsWith('#/tasbih') ||
      route.startsWith('#/favorites')) return 'adhkar';
  if (route.startsWith('#/quran')) return 'quran';
  if (route.startsWith('#/more') || route.startsWith('#/calendar') ||
      route.startsWith('#/settings/appearance') || route.startsWith('#/install') ||
      route.startsWith('#/data') || route.startsWith('#/sources')) return 'more';
  return 'today';
}

function drawTabs(activeId) {
  tabBar.replaceChildren(el('div', { class: 'tabs' }, TABS.map((tab) =>
    el('button', {
      class: 'tab-btn', type: 'button',
      'aria-current': tab.id === activeId ? 'page' : null,
      'aria-label': tab.name,
      onclick: () => ctx.go(tab.route),
    }, [
      el('span', { class: 't-icon', 'aria-hidden': 'true', text: tab.icon }),
      el('span', { text: tab.name }),
    ]),
  )));
}

function parseRoute() {
  const hash = location.hash || '#/today';
  const parts = hash.replace(/^#\//, '').split('/').filter(Boolean);
  return { hash, parts };
}

async function render(keepScroll = false) {
  const { hash, parts } = parseRoute();
  if (currentRoute && !keepScroll) {
    scrollPositions.set(currentRoute, window.scrollY);
  }
  for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } }
  cleanups = [];
  currentRoute = hash;
  drawTabs(tabForRoute(hash));
  updateHeader();
  viewRoot.replaceChildren();

  const [head, sub, a, b] = parts;
  try {
    if (!head || head === 'today') await renderToday(ctx, viewRoot);
    else if (head === 'prayer') renderPrayer(ctx, viewRoot);
    else if (head === 'month') renderMonth(ctx, viewRoot);
    else if (head === 'qibla') renderQibla(ctx, viewRoot);
    else if (head === 'adhkar' && !sub) renderAdhkarHome(ctx, viewRoot);
    else if (head === 'adhkar' && sub) renderAdhkarCategory(ctx, viewRoot, sub, a || null);
    else if (head === 'favorites') renderFavorites(ctx, viewRoot);
    else if (head === 'tasbih') renderTasbih(ctx, viewRoot);
    else if (head === 'quran' && !sub) await renderQuranHome(ctx, viewRoot);
    else if (head === 'quran' && sub === 'read') {
      await renderQuranReader(ctx, viewRoot, Number(a) || 1, Number(b) || 1);
    } else if (head === 'more') renderMore(ctx, viewRoot);
    else if (head === 'calendar') renderCalendar(ctx, viewRoot);
    else if (head === 'install') renderInstall(ctx, viewRoot);
    else if (head === 'data') renderData(ctx, viewRoot);
    else if (head === 'sources') renderSources(ctx, viewRoot);
    else if (head === 'settings' && sub === 'city') renderCitySettings(ctx, viewRoot);
    else if (head === 'settings' && sub === 'prayer') renderPrayerSettings(ctx, viewRoot);
    else if (head === 'settings' && sub === 'alerts') renderAlertsSettings(ctx, viewRoot);
    else if (head === 'alarms') renderAlarms(ctx, viewRoot);
    else if (head === 'settings' && sub === 'appearance') renderAppearance(ctx, viewRoot);
    else await renderToday(ctx, viewRoot);
  } catch (err) {
    console.error(err);
    viewRoot.replaceChildren(el('div', { class: 'error-box' }, [
      el('p', { text: 'حدث خطأ أثناء عرض الصفحة.' }),
      el('button', { class: 'btn', type: 'button', text: 'إعادة المحاولة', onclick: () => render(true) }),
    ]));
  }

  if (!keepScroll) {
    const saved = scrollPositions.get(hash);
    window.scrollTo(0, saved ?? 0);
  }
}

function updateHeader() {
  const settings = store.state.settings;
  document.getElementById('header-sub').textContent =
    `${settings.city.name} • ${formatTimeInTz(settings.city.tz, new Date())}`;
}

// Offline badge
function drawOnline() {
  document.getElementById('offline-badge').hidden = navigator.onLine;
}
window.addEventListener('online', drawOnline);
window.addEventListener('offline', drawOnline);

// Daily rollover at city midnight + refresh on resume.
let midnightTimer = null;
function scheduleMidnight() {
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(() => {
    render(true);
    scheduleMidnight();
  }, msUntilMidnightInTz(store.state.settings.city.tz));
}
// Immediate catch-up: returning to the app (tab switch back, bfcache
// restore, window focus) checks due alarms at once instead of waiting
// for the 15s interval. Dedupe keys keep this from ever re-ringing.
function catchUpAlarmChecks() {
  prearmedAudio.pruneStale(); // no late adhan/alarm on return
  if (ringingAlarmId) {
    // Already ringing (fired in the background): keep its sheet visible
    // and retry the sound if it never actually started. A prayer sheet
    // must not replace the ringing alarm sheet here.
    ensureRingingSheetVisible();
    retryRingingAlarmSound();
    scheduleNextAlarmCheck();
    return;
  }
  checkPrayerAlert();
  checkOrdinaryAlarms();
  scheduleNextAlarmCheck();
  syncPrearmedAudio();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // While an alarm is ringing, re-rendering the view must not disturb
    // its sheet; catch-up retries the sound instead.
    if (!ringingAlarmId) render(true);
    scheduleMidnight();
    catchUpAlarmChecks();
    // A resumed (not reopened) PWA should still pick up new releases.
    swRegistration?.update?.().catch(() => {});
  }
});
window.addEventListener('pageshow', catchUpAlarmChecks);
window.addEventListener('focus', catchUpAlarmChecks);

// ---- Prayer alerts + ordinary alarms ----
// Both fire while the app is open or running in the background, with a
// system notification when permission was granted. A closed app / locked
// phone is NOT guaranteed in the web version (needs Web Push with a
// server, or a native wrapper) — the UI and README say so explicitly.
let alerted;
try {
  alerted = new Set(JSON.parse(localStorage.getItem('zad-al-yawm:alerted') || '[]'));
} catch {
  alerted = new Set();
}
function rememberAlerted(key) {
  alerted.add(key);
  try {
    localStorage.setItem('zad-al-yawm:alerted', JSON.stringify([...alerted].slice(-60)));
  } catch { /* storage blocked */ }
}

async function showSystemNotification(title, body, tag, vibrate) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const options = {
    body,
    tag,
    renotify: true,
    silent: false,
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    ...(vibrate ? { vibrate: [200, 100, 200] } : {}),
  };
  try {
    const registration = swRegistration || await navigator.serviceWorker?.getRegistration?.();
    if (registration?.showNotification) {
      await registration.showNotification(title, options);
      return;
    }
  } catch { /* fall through to the Notification constructor */ }
  try { new Notification(title, options); } catch { /* unsupported here */ }
}

function vibrateDevice(enabled = true) {
  if (!enabled) return;
  try { navigator.vibrate?.([200, 100, 200, 100, 400]); } catch { /* unsupported */ }
}

function firePrayerAlert(prayer, minutesBefore, isTest = false) {
  const settings = store.state.settings;
  const alerts = settings.alerts;
  const title = isTest
    ? '🔔 تجربة تنبيه الصلاة'
    : minutesBefore > 0
      ? `تبقّى ${Math.max(1, Math.ceil((prayer.at - Date.now()) / 60000))} دقائق على ${prayer.name}`
      : `حان وقت ${prayer.name}`;
  const body = `${prayer.name} — ${formatTimeInTz(settings.city.tz, prayer.at)} في ${settings.city.name}`;
  showSystemNotification(title, body, `prayer-${prayer.id || 'test'}`, alerts.vibrate);
  vibrateDevice(alerts.vibrate);
  showAdhanStopSheet(prayer, minutesBefore, isTest);
  const trigger = prayer.at.getTime() - minutesBefore * 60000;
  const tooLate = !isTest &&
    isTooLateToSound(trigger, Date.now(), ADHAN_LATE_TOLERANCE_MS);
  if (tooLate) {
    // Noticed long after its time (app was frozen/closed): the
    // adhan must not sound now at an arbitrary time.
    prearmedAudio.stop('adhan');
    armedPrayerAlert = null;
  } else if (alerts.sound && !isTest &&
      prearmedAudio.raise('adhan', store.state.settings.alarmVolume)) {
    // Already scheduled/started silently in advance; raising the gain
    // is the whole fire-time action, so it sounds in the background.
    registerAudioSource('adhan', 'الأذان', () => {
      prearmedAudio.stop('adhan');
      unregisterAudioSource('adhan');
    });
  } else if (alerts.sound) {
    if (!isTest) prearmedAudio.stop('adhan'); // cancel scheduled gain
    ctx.playAdhan(false, true);
  }
  if (!isTest) render(true);
}

function checkPrayerAlert() {
  const settings = store.state.settings;
  const alerts = settings.alerts;
  if (!alerts?.enabled) return;
  const now = new Date();
  const todayKey = dateKeyInTz(settings.city.tz, now);
  // Tomorrow too: a "minutes before Fajr" alert can fall before midnight.
  for (const dateKey of [addDaysToKey(todayKey, -1), todayKey, addDaysToKey(todayKey, 1)]) {
    const times = engine.timesForDate(settings, dateKey);
    for (const { id, name } of COUNTDOWN_PRAYERS) {
      if (!alerts.prayers[id]) continue;
      const at = times[id];
      const trigger = at.getTime() - alerts.minutesBefore * 60000;
      const key = `${dateKey}:${id}:${alerts.minutesBefore}:${settings.city.lat},${settings.city.lon}:${settings.method}`;
      const windowMs = ADHAN_LATE_TOLERANCE_MS; // never fire/sound late
      if (now.getTime() >= trigger && now.getTime() - trigger < windowMs &&
          !alerted.has(key)) {
        rememberAlerted(key);
        firePrayerAlert({ id, name, at }, alerts.minutesBefore);
        return;
      }
    }
  }
}

let ringingAlarmId = null;
let ringingAlarmState = null; // { alarm, startAlarmSound, sheet, sheetBackdrop,
//   soundMutedByUser, soundDeadline, startGeneration, finished }

// Is alarm sound genuinely audible right now (not merely attempted)?
function isAlarmSoundActuallyPlaying() {
  if (prearmedAudio.isAudible('alarm')) return true;
  if (backgroundKeepAlive.isTonePlaying) return true;
  if (tonePlayer.isSoundPlaying) return true;
  return Boolean(ringingAlarmState?.alarm.tone === 'adhan' &&
    !adhanAudio.paused && !adhanAudio.ended);
}

function ensureRingingSheetVisible() {
  const state = ringingAlarmState;
  if (!state?.sheet || state.finished) return;
  if (!document.contains(state.sheet) && state.sheetBackdrop) {
    document.getElementById('sheet-root')?.replaceChildren(state.sheetBackdrop);
  }
}

// Safety net only: the design goal is automatic background ringing.
// If the sound was blocked in the background, returning to the app or
// tapping anywhere retries it. Never restarts sound that is genuinely
// playing, never overrides the user's stop-sound, and never rings past
// the 5-minute cap.
function retryRingingAlarmSound() {
  const state = ringingAlarmState;
  if (!state || state.finished || state.soundMutedByUser) return false;
  if (Date.now() >= state.soundDeadline) return false;
  if (isAlarmSoundActuallyPlaying()) return false;
  state.startAlarmSound();
  return true;
}

function fireOrdinaryAlarm(alarm, due) {
  ringingAlarmId = alarm.id;
  // Do NOT suspend the keep-alive here: its live audio session is what
  // lets the tone start automatically in the background. If it was
  // suspended for earlier audio, resume it underneath the alarm.
  if (backgroundKeepAlive.desired) backgroundKeepAlive.resume();
  const toneName = ALARM_TONES.find((t) => t.id === alarm.tone)?.name || '';
  const title = `⏰ ${alarm.label || 'منبه'}`;
  const body = `${formatClockTime(alarm.time)}${alarm.label ? ` — ${alarm.label}` : ''}`;
  showSystemNotification(title, body, `alarm-${alarm.id}`, true);
  vibrateDevice(true);

  const state = {
    alarm,
    startAlarmSound: null,
    sheet: null,
    sheetBackdrop: null,
    soundMutedByUser: false,
    soundDeadline: Date.now() + 5 * 60 * 1000,
    startGeneration: 0,
    finished: false,
  };
  ringingAlarmState = state;

  // Ring the chosen tone repeatedly until stop/snooze (capped at 5 minutes
  // so a forgotten alarm does not sound forever). Primary route for
  // automatic background sound: the tone was pre-armed silently before
  // the alarm (see prearmed-audio.js), so fire time only raises its
  // gain — no play()/start() for iOS to reject. Fallbacks: ring
  // through the keep-alive element, the primed TonePlayer element,
  // then generated beeps; retry on return is only a safety net.
  const startAlarmSound = async ({ manual = false } = {}) => {
    if (state.finished) return;
    if (manual) {
      state.soundMutedByUser = false;
      state.soundDeadline = Date.now() + 5 * 60 * 1000;
    }
    const generation = ++state.startGeneration;
    const volume = store.state.settings.alarmVolume;
    const toneFile = alarm.tone === 'adhan' ? 'assets/adhan.mp3' : TONE_FILES[alarm.tone];
    const armCapTimer = () => {
      clearTimeout(alarmSoundCapTimer);
      alarmSoundCapTimer = setTimeout(() => {
        // Cap reached: silence the sound; the sheet stays for
        // stop/snooze and retries must not restart it afterwards.
        state.soundDeadline = Date.now();
        stopAllAlarmSound();
      }, Math.max(0, state.soundDeadline - Date.now()));
    };
    const ringPrearmed = () => {
      registerAudioSource('tone', 'نغمة المنبه', () => {
        prearmedAudio.stop('alarm');
        unregisterAudioSource('tone');
      });
      armCapTimer();
    };
    if (prearmedAudio.raise('alarm', volume)) {
      ringPrearmed();
      return;
    }
    if (manual) await prearmedAudio.unlock();
    if (generation !== state.startGeneration || state.finished) return;
    if (toneFile && prearmedAudio.contextRunning) {
      // Not armed in time (e.g. decode finished late): arm now while
      // the context is already running, then raise the gain.
      const armed = await prearmedAudio.arm({
        key: 'alarm', file: toneFile, at: Date.now(), loop: true, volume,
      });
      if (generation !== state.startGeneration || state.finished) {
        prearmedAudio.stop('alarm');
        return;
      }
      if (armed && prearmedAudio.raise('alarm', volume)) {
        ringPrearmed();
        return;
      }
      prearmedAudio.stop('alarm'); // cancel any scheduled gain
    }
    if (!backgroundKeepAlive.isTonePlaying) stopAllAlarmSound();
    armCapTimer();

    if (toneFile && backgroundKeepAlive.playing) {
      const rang = await backgroundKeepAlive.playToneOverSession(toneFile, volume);
      if (generation !== state.startGeneration || state.finished) {
        if (rang) backgroundKeepAlive.stopTone();
        return;
      }
      if (rang) {
        registerAudioSource('tone', 'نغمة المنبه', () => backgroundKeepAlive.stopTone());
        return;
      }
    }
    if (generation !== state.startGeneration || state.finished) return;
    if (alarm.tone === 'adhan') {
      adhanAudio.loop = true;
      adhanAudio.muted = false;
      adhanAudio.volume = Math.min(1, volume || 1);
      adhanAudio.currentTime = 0;
      adhanAudio.play().then(
        () => { adhanPrimed = true; },
        () => {
          if (generation === state.startGeneration && !state.finished) {
            tonePlayer.playFallback({ loop: true, volume });
          }
        },
      );
    } else if (!tonePlayer.play(alarm.tone, { loop: true, volume })) {
      tonePlayer.playFallback({ loop: true, volume });
    }
  };
  state.startAlarmSound = startAlarmSound;
  startAlarmSound();

  const finish = (snoozeMinutes) => {
    if (state.finished) return;
    state.finished = true;
    state.startGeneration += 1;
    stopAllAlarmSound();
    ringingAlarmId = null;
    if (ringingAlarmState === state) ringingAlarmState = null;
    store.update((s) => {
      const target = s.alarms.find((a) => a.id === alarm.id);
      if (!target) return;
      target.lastFiredKey = due.key;
      if (snoozeMinutes) {
        target.snoozeUntil = snoozeTime(new Date(), snoozeMinutes);
        target.enabled = true;
      } else {
        target.snoozeUntil = null;
        if (target.repeat === 'once') target.enabled = false;
      }
    });
    close();
    render(true);
    syncBackgroundKeepAlive();
  };

  const { close, sheet } = openSheet(title, [
    el('p', { class: 'center', style: 'font-size:1.6rem;font-weight:800;margin:0', text: formatClockTime(alarm.time) }),
    el('p', {
      class: 'center muted',
      text: `${alarm.label ? `${alarm.label} • ` : ''}النغمة: ${toneName}${due.snoozed ? ' • بعد الغفوة' : ''}`,
    }),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn', type: 'button', text: 'إيقاف المنبه',
        onclick: () => finish(0),
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: '⏹ إيقاف الصوت فقط',
        onclick: () => stopAllAudio(),
      }),
    ]),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: '🔊 تشغيل الصوت الآن',
        onclick: () => startAlarmSound({ manual: true }),
      }),
    ]),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'غفوة 5 دقائق',
        onclick: () => finish(5),
      }),
      el('button', {
        class: 'btn btn-secondary', type: 'button', text: 'غفوة 10 دقائق',
        onclick: () => finish(10),
      }),
    ]),
  ], { onClose: () => finish(0) });
  state.sheet = sheet;
  state.sheetBackdrop = sheet.parentElement;
}

function checkOrdinaryAlarms() {
  if (ringingAlarmId) return;
  const now = new Date();
  for (const alarm of store.state.alarms) {
    const due = dueAlarmOccurrence(alarm, now);
    if (due) {
      // Mark ringing BEFORE persisting: the store update triggers
      // syncBackgroundKeepAlive, which must not stop the live session
      // in the instant before the tone starts.
      ringingAlarmId = alarm.id;
      // Persist the dedupe key immediately so a reload cannot re-ring it;
      // stop/snooze then decide the alarm's next state.
      store.update((s) => {
        const target = s.alarms.find((a) => a.id === alarm.id);
        if (target) target.lastFiredKey = due.key;
      });
      fireOrdinaryAlarm(alarm, due);
      return;
    }
  }
}

// Existing 15s check also re-evaluates the keep-alive window (starts it
// when the next alarm enters the 2-hour window, stops it afterwards).
// No extra timers or wake locks: battery stays light.
setInterval(() => {
  checkPrayerAlert();
  checkOrdinaryAlarms();
  syncBackgroundKeepAlive();
}, 15000);

// A dedicated timer for the next ordinary alarm so it rings on time while
// the app is open (the 15s interval alone can ring up to 15s late, and
// background timers may be throttled — hence both, plus the due window).
let nextAlarmTimer = null;
function scheduleNextAlarmCheck() {
  clearTimeout(nextAlarmTimer);
  const next = nextEnabledAlarm();
  if (!next) return;
  if (next.alarm.tone !== 'adhan') tonePlayer.preload(next.alarm.tone);
  const delay = next.at.getTime() - Date.now() + 250;
  nextAlarmTimer = setTimeout(() => {
    checkOrdinaryAlarms();
    scheduleNextAlarmCheck();
  }, Math.max(250, Math.min(delay, 5 * 60 * 1000)));
}
store.subscribe(() => {
  scheduleNextAlarmCheck();
  syncBackgroundKeepAlive();
});
scheduleNextAlarmCheck();
syncBackgroundKeepAlive();
setInterval(updateHeader, 30000);

// Service worker: silent updates only. A new version activates in the
// background (skipWaiting in sw.js) and is used from the next open; the
// app never shows an update banner and never force-reloads the session.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
      swRegistration = registration;
      registration.update?.().catch(() => {});
    } catch (err) {
      console.warn('Service worker registration failed', err);
    }
  });
}
applyTheme();
drawOnline();
scheduleMidnight();
window.addEventListener('hashchange', () => render());
render();
setTimeout(() => { checkPrayerAlert(); checkOrdinaryAlarms(); }, 1000);
