import { Store } from './store.js';
import { createPrayerEngine, COUNTDOWN_PRAYERS } from './prayer.js';
import { dateKeyInTz, msUntilMidnightInTz, formatTimeInTz, formatClockTime, addDaysToKey } from './time.js';
import { dueAlarmOccurrence, nextAlarmOccurrence, snoozeTime, ALARM_TONES } from './alarms.js';
import { TonePlayer, TONE_FILES } from './tones.js';
import { stopCounterSound } from './counter-sound.js';
import { BackgroundKeepAlive, shouldRunBackgroundKeepAlive } from './background-audio.js';
import {
  PrearmedAudio, ALARM_ARM_WINDOW_MS, PRAYER_ARM_WINDOW_MS, shouldArmAt,
  ADHAN_LATE_TOLERANCE_MS, ALARM_LATE_TOLERANCE_MS, isTooLateToSound, isAdhanFile,
} from './prearmed-audio.js';
import {
  AdhanGuard, shouldUnlockAudioFromGesture, isAdhanSessionValidOnResume,
  shouldReloadForServiceWorkerUpdate,
} from './adhan-guard.js';
import { el, toast, openSheet } from './ui.js';
import { initAnalytics } from './analytics.js';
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
  APP_VERSION,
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
// Anonymous aggregate statistics; inert (no network) until the
// analytics endpoint is configured in js/analytics.js.
initAnalytics(store, APP_VERSION);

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
let adhanSheetEl = null;
// Hard single-adhan lock across EVERY route (pre-armed prayer slot,
// pre-armed alarm slot, element, keep-alive element, tone fallback).
// Omar opened the app to two adhans together that would not stop:
// routes registered over each other in the source map, a pending
// arm could start after stop, and the stop tap itself resumed the
// frozen context. The guard + full-silence stop below close all
// three holes; a user stop also poisons that prayer's key.
const adhanGuard = new AdhanGuard();
let activeAdhanKey = null;
let lastResumeAt = 0; // last return-to-app moment (pageshow/focus/visible)

function prayerAdhanKey(prayer) {
  return prayer ? `prayer:${prayer.id || prayer.name}:${prayer.at?.getTime?.()}` : null;
}

function adhanIsAudible() {
  return adhanGuard.isActive ||
    prearmedAudio.isAudible('adhan') ||
    (isAdhanFile(prearmedAudio.slotFile('alarm')) &&
      prearmedAudio.isAudible('alarm')) ||
    Boolean(!adhanAudio.paused && !adhanAudio.ended && !adhanAudio.muted);
}

// Silence every adhan-capable source except an optionally kept
// pre-armed slot. Pending arms are cancelled too (generation tokens
// in prearmed-audio), so nothing can start after this returns.
function silenceAdhanSources({ keepPrearmedKey = null } = {}) {
  prearmedAudio.stopAdhanSlots(keepPrearmedKey);
  tonePlayer.stop();
  backgroundKeepAlive.stopTone();
  intentionalAdhanPause = !adhanAudio.paused;
  try { adhanAudio.pause(); } catch { /* ignore */ }
  adhanAudio.loop = false;
  try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
}

// The one true adhan stop: guard first (no handler can restart the
// same prayer), then every source, sheet, and media session.
function stopAdhanEverywhere(key = null) {
  adhanGuard.stop(key || activeAdhanKey || prayerAdhanKey(armedPrayerAlert));
  activeAdhanKey = null;
  armedPrayerAlert = null;
  silenceAdhanSources();
  unregisterAudioSource('adhan');
  clearMediaSession();
  closeAdhanSheet();
}

// Hard rule (Omar, 2026-12-25): opening/returning to the app must
// NEVER start or resume adhan sound outside prayer time. A frozen
// page simply continues its element/context on reopen and no fire
// handler runs, so every return validates the sounding adhan
// against its trigger first. Stale or session-less adhan sound is
// killed silently — no sheet, no toast. Returns true if it killed
// something (callers then skip unlock/prime for that gesture).
function validateAdhanOnResume({ resumeEvent = true } = {}) {
  const now = Date.now();
  if (resumeEvent) prearmedAudio.pruneStale(now, { onResume: true });
  let killed = false;
  const session = adhanGuard.active;
  const sessionValid = isAdhanSessionValidOnResume(
    session, now, ADHAN_LATE_TOLERANCE_MS);
  // Only a genuine return judges a claimed session by trigger age:
  // a tap minutes into a legitimately started foreground adhan must
  // not silence it. Session-less rogue sound is always killed.
  if (session && !sessionValid && resumeEvent) {
    stopAdhanEverywhere();
    killed = true;
  }
  if (!adhanGuard.isActive) {
    // No valid session: any audible adhan route is rogue/frozen.
    if (!adhanAudio.paused && !adhanAudio.ended && !adhanAudio.muted) {
      stopAdhanEverywhere();
      killed = true;
    }
    for (const key of ['adhan', 'alarm']) {
      const info = prearmedAudio.slotInfo(key);
      if (info && isAdhanFile(info.file) && prearmedAudio.isAudible(key)) {
        prearmedAudio.stop(key);
        if (key === 'adhan') armedPrayerAlert = null;
        killed = true;
      }
    }
    if (backgroundKeepAlive.isTonePlaying &&
        isAdhanFile(backgroundKeepAlive.toneFile)) {
      backgroundKeepAlive.stopTone();
      killed = true;
    }
    if (killed) closeAdhanSheet();
  } else {
    // Valid session: silence any OTHER route that resumed alongside.
    const source = adhanGuard.active.source;
    if (source !== 'element' && source !== 'alarm-element' &&
        !adhanAudio.paused && !adhanAudio.ended && !adhanAudio.muted) {
      intentionalAdhanPause = true;
      try { adhanAudio.pause(); } catch { /* ignore */ }
      try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
      killed = true;
    }
    if (source !== 'prearmed-adhan' && prearmedAudio.isAudible('adhan')) {
      prearmedAudio.stop('adhan');
      killed = true;
    }
    if (source !== 'alarm' && backgroundKeepAlive.isTonePlaying &&
        isAdhanFile(backgroundKeepAlive.toneFile)) {
      backgroundKeepAlive.stopTone();
      killed = true;
    }
  }
  // Ordinary alarm past its 5-minute cap must not resume sounding.
  if (ringingAlarmState && !ringingAlarmState.finished &&
      now >= ringingAlarmState.soundDeadline &&
      isAlarmSoundActuallyPlaying()) {
    if (ringingAlarmState.adhanKey) {
      adhanGuard.stop(ringingAlarmState.adhanKey);
      if (activeAdhanKey === ringingAlarmState.adhanKey) activeAdhanKey = null;
    }
    stopAllAlarmSound();
    killed = true;
  }
  return killed;
}
const prearmedAudio = new PrearmedAudio({
  onEnded: (key) => {
    if (key === 'adhan') {
      adhanGuard.end();
      activeAdhanKey = null;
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
      const adhanKey = prayerAdhanKey(armedPrayerAlert) || 'prearmed-adhan';
      const triggerAt = armedPrayerAlert?.trigger ?? null;
      // Audible without a current prayer trigger (frozen slot that
      // only continued on reopen): kill silently, no sheet, no sound.
      if (!isAdhanSessionValidOnResume(
        { triggerAt }, Date.now(), ADHAN_LATE_TOLERANCE_MS)) {
        prearmedAudio.stop('adhan');
        armedPrayerAlert = null;
        return;
      }
      if (adhanGuard.isStopped(adhanKey) ||
          !adhanGuard.begin('prearmed-adhan', adhanKey, {
            triggerAt, startedAt: Date.now(),
            toleranceMs: ADHAN_LATE_TOLERANCE_MS,
          })) {
        // User already stopped this prayer, or another adhan route
        // is sounding: this one must not join in.
        prearmedAudio.stop('adhan');
        return;
      }
      activeAdhanKey = adhanKey;
      silenceAdhanSources({ keepPrearmedKey: 'adhan' });
      registerAudioSource('adhan', 'الأذان', () => stopAllAudio());
      if (armedPrayerAlert) {
        showAdhanStopSheet(armedPrayerAlert,
          store.state.settings.alerts.minutesBefore);
      }
    } else if (key === 'alarm' && !ringingAlarmId) {
      const info = prearmedAudio.slotInfo('alarm');
      if (isAdhanFile(info?.file) &&
          (adhanGuard.isActive ||
           isTooLateToSound(info.at, Date.now(), ALARM_LATE_TOLERANCE_MS))) {
        prearmedAudio.stop('alarm'); // never a second/late adhan
        return;
      }
      checkOrdinaryAlarms(); // shows the ringing sheet with stop/snooze
    }
  },
});

function closeAdhanSheet() {
  const close = adhanSheetClose;
  adhanSheetClose = null;
  adhanSheetKey = null;
  adhanSheetEl = null;
  close?.();
}

// In-context stop control whenever the adhan is audible.
function showAdhanStopSheet(prayer, minutesBefore, isTest = false) {
  const key = isTest ? 'test' : `${prayer.id || prayer.name}:${prayer.at?.getTime?.()}`;
  // One adhan sheet max, and only trust it while still in the DOM
  // (openSheet replaces any previous sheet wholesale).
  if (adhanSheetKey === key && adhanSheetEl?.isConnected) return;
  closeAdhanSheet();
  const settings = store.state.settings;
  const title = isTest
    ? '🔔 تجربة تنبيه الصلاة'
    : minutesBefore > 0
      ? `تبقّى ${Math.max(1, Math.ceil((prayer.at - Date.now()) / 60000))} دقائق على ${prayer.name}`
      : `حان وقت ${prayer.name}`;
  const body = `${prayer.name} — ${formatTimeInTz(settings.city.tz, prayer.at)} في ${settings.city.name}`;
  const { close, sheet } = openSheet(title, [
    el('p', { class: 'center', text: body }),
    el('div', { class: 'btn-row mt' }, [
      el('button', {
        class: 'btn', type: 'button', text: 'إيقاف الصوت وإغلاق',
        onclick: () => { stopAllAudio(); closeAdhanSheet(); },
      }),
    ]),
  ], { onClose: () => {
    if (adhanSheetKey === key) {
      adhanSheetClose = null; adhanSheetKey = null; adhanSheetEl = null;
    }
  } });
  adhanSheetClose = close;
  adhanSheetKey = key;
  adhanSheetEl = sheet;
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
  // Decide both candidates first, then arm at most ONE adhan-file
  // slot: arming the prayer adhan and an ordinary alarm whose tone
  // is also the adhan let both become audible on resume — two
  // adhans together. The earlier trigger wins the slot; the other
  // event keeps its element/keep-alive fallback at fire time.
  const nextAlarm = (!ringingAlarmId && !prearmedAudio.isAudible('alarm'))
    ? nextEnabledAlarm() : null;
  const alarmFile = nextAlarm
    ? (nextAlarm.alarm.tone === 'adhan'
      ? 'assets/adhan.mp3' : TONE_FILES[nextAlarm.alarm.tone])
    : null;
  const armAlarm = Boolean(nextAlarm && alarmFile &&
    shouldArmAt(nextAlarm.at.getTime(), now, ALARM_ARM_WINDOW_MS));
  const prayer = !prearmedAudio.isAudible('adhan') ? nextPrayerAlert() : null;
  const armPrayer = Boolean(prayer &&
    shouldArmAt(prayer.trigger, now, PRAYER_ARM_WINDOW_MS) &&
    !adhanGuard.isStopped(prayerAdhanKey(prayer)));
  const adhanBusy = adhanGuard.isActive || adhanIsAudible();
  let armAlarmFinal = armAlarm && !(adhanBusy && isAdhanFile(alarmFile));
  let armPrayerFinal = armPrayer && !adhanBusy;
  if (armAlarmFinal && armPrayerFinal && isAdhanFile(alarmFile)) {
    if (nextAlarm.at.getTime() <= prayer.trigger) armPrayerFinal = false;
    else armAlarmFinal = false;
  }
  if (armAlarmFinal) {
    prearmedAudio.arm({
      key: 'alarm', file: alarmFile, at: nextAlarm.at.getTime(),
      loop: true, volume,
    });
  } else if (!ringingAlarmId && !prearmedAudio.isAudible('alarm')) {
    prearmedAudio.stop('alarm');
  }
  if (armPrayerFinal) {
    armedPrayerAlert = prayer;
    prearmedAudio.arm({
      key: 'adhan', file: 'assets/adhan.mp3',
      at: prayer.trigger, loop: false, volume,
    });
  } else if (!prearmedAudio.isAudible('adhan')) {
    prearmedAudio.stop('adhan');
    if (!adhanGuard.isActive) armedPrayerAlert = null;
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
    // System stop must silence EVERYTHING, not just whichever route
    // happened to register last.
    const onStop = () => { stopAllAudio(); };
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
  // Guard FIRST: from this instant no interval, catch-up, gesture,
  // or pending async arm/play may (re)start this adhan.
  adhanGuard.stop(activeAdhanKey || prayerAdhanKey(armedPrayerAlert));
  activeAdhanKey = null;
  armedPrayerAlert = null;
  if (ringingAlarmState) {
    ringingAlarmState.soundMutedByUser = true;
    ringingAlarmState.startGeneration += 1;
  }
  keepAliveSuppressed = true;
  prearmedAudio.stopAll(); // both slots + pending arms
  backgroundKeepAlive.stop(); // keep-alive element + any tone on it
  tonePlayer.stop();
  intentionalAdhanPause = !adhanAudio.paused;
  try { adhanAudio.pause(); } catch { /* ignore */ }
  adhanAudio.loop = false;
  try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
  const sources = [...activeAudioSources.values()];
  activeAudioSources.clear();
  for (const { stop } of sources) {
    try { stop(); } catch { /* already stopped */ }
  }
  clearTimeout(alarmSoundCapTimer);
  clearMediaSession();
  closeAdhanSheet();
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
  // Never prime over a sounding adhan: the muted play/pause cycle
  // would register over the real source and its pause could be
  // mistaken for an external stop.
  if (adhanPrimed || !adhanAudio.paused || adhanIsAudible()) return;
  try {
    adhanAudio.muted = true;
    adhanAudio.volume = 0;
    await adhanAudio.play();
    intentionalAdhanPause = true;
    adhanAudio.pause();
    try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
    // Primed only once the element is confirmed paused. The element
    // stays MUTED at volume 0 afterwards: unmuting here (the old
    // finally block) could make a delayed play() audible outside
    // prayer time. Only an explicit adhan start unmutes it.
    if (adhanAudio.paused && !adhanGuard.isActive) adhanPrimed = true;
  } catch { /* will retry on the next gesture */ } finally {
    if (!adhanAudio.paused) {
      intentionalAdhanPause = true;
      try { adhanAudio.pause(); } catch { /* ignore */ }
    }
    adhanAudio.muted = true;
    adhanAudio.volume = 0;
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
  // A tap on ANY sheet (above all the adhan stop sheet) must never
  // unlock/resume/prime audio: pointerdown fires before the stop
  // button's click, and resuming a frozen context there made a
  // scheduled adhan audible right as Omar tapped stop — and
  // un-suppressed the keep-alive his stop was about to set.
  // A return/tap first proves any sounding adhan belongs to a
  // current prayer; a stale one is killed and this tap unlocks
  // nothing.
  if (validateAdhanOnResume({
    resumeEvent: Date.now() - lastResumeAt < 15000,
  })) return;
  const inSheet = Boolean(event?.target?.closest?.('.sheet, .sheet-backdrop'));
  if (!shouldUnlockAudioFromGesture({
    inSheet, adhanActive: adhanIsAudible(),
  })) return;
  // Safety net: a tap/keypress while an alarm sheet is ringing but
  // its sound never started (blocked in the background) retries it.
  if (ringingAlarmId && event?.key !== 'Escape') {
    if (retryRingingAlarmSound()) return;
  }
  syncBackgroundKeepAlive({ fromGesture: true });
  if (activeAudioSources.size || adhanIsAudible()) return;
  const next = nextEnabledAlarm();
  if (next) primeAlarmAudio(next.alarm.tone);
  const alerts = store.state.settings.alerts;
  if (alerts?.enabled && alerts.sound) primeAdhanAudio();
}
window.addEventListener('pointerdown', unlockAudioFromGesture, { passive: true });
window.addEventListener('keydown', unlockAudioFromGesture);
for (const eventName of ['play', 'playing']) {
  adhanAudio.addEventListener(eventName, () => {
    if (adhanAudio.muted) return; // priming cycle, not real adhan
    const source = adhanGuard.active?.source;
    if (source !== 'element' && source !== 'alarm-element') {
      // Element sounding without a claimed adhan session (frozen
      // page resuming, delayed priming play): silence it at once.
      stopAdhanEverywhere();
      return;
    }
    if (!isAdhanSessionValidOnResume(
      adhanGuard.active, Date.now(), ADHAN_LATE_TOLERANCE_MS) &&
        Date.now() - lastResumeAt < 10000) {
      // Playback (re)starting right after a return to the app, for
      // a trigger that is no longer current: frozen resume, kill.
      // A legit foreground adhan is not cut by buffering events
      // long after the last return.
      stopAdhanEverywhere();
      return;
    }
    registerAudioSource('adhan', 'الأذان', () => stopAllAudio());
  });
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
  // Silence every route and poison the key; never resume/restart.
  stopAdhanEverywhere();
});
for (const eventName of ['ended', 'error']) {
  adhanAudio.addEventListener(eventName, () => {
    if (adhanGuard.active?.source === 'element' ||
        adhanGuard.active?.source === 'alarm-element') {
      adhanGuard.end();
      activeAdhanKey = null;
    }
    unregisterAudioSource('adhan');
    closeAdhanSheet();
  });
}

function stopAllAlarmSound() {
  prearmedAudio.stop('alarm');
  backgroundKeepAlive.stopTone();
  tonePlayer.stop();
  // The element may be carrying the PRAYER adhan, not the alarm:
  // only pause it when it is not the guard's active prayer adhan.
  const prayerAdhanOnElement = adhanGuard.active?.source === 'element' &&
    String(activeAdhanKey || '').startsWith('prayer:');
  if (!prayerAdhanOnElement) {
    intentionalAdhanPause = !adhanAudio.paused;
    try { adhanAudio.pause(); } catch { /* ignore */ }
    try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
    adhanAudio.loop = false;
    unregisterAudioSource('adhan');
  }
  clearTimeout(alarmSoundCapTimer);
  unregisterAudioSource('tone');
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
  playAdhan(manual = false, fallback = false, key = 'manual-adhan', triggerAt = null) {
    // Claim the single-adhan lock first; if another route already
    // sounds, this start simply does not happen.
    const token = adhanGuard.begin('element', key, {
      explicit: manual,
      triggerAt: manual ? Date.now() : (triggerAt ?? Date.now()),
      startedAt: Date.now(),
      toleranceMs: ADHAN_LATE_TOLERANCE_MS,
    });
    if (!token) return false;
    activeAdhanKey = key;
    silenceAdhanSources(); // pre-armed slots, keep-alive tone, fallback
    adhanAudio.muted = false;
    adhanAudio.loop = false;
    adhanAudio.volume = Math.min(1, store.state.settings.alarmVolume || 1);
    try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
    let attempt;
    try { attempt = adhanAudio.play(); } catch { attempt = null; }
    Promise.resolve(attempt).then(
      () => {
        if (!adhanGuard.isCurrent(token)) {
          // Stopped while play() was pending: silence immediately.
          intentionalAdhanPause = true;
          try { adhanAudio.pause(); } catch { /* ignore */ }
          return;
        }
        adhanPrimed = true;
        registerAudioSource('adhan', 'الأذان', () => stopAllAudio());
        if (manual) toast('يُشغَّل صوت الأذان للتجربة');
      },
      () => {
        if (!adhanGuard.isCurrent(token)) return; // user stopped
        if (fallback) {
          tonePlayer.playFallback({ volume: store.state.settings.alarmVolume });
        } else {
          adhanGuard.end(token);
          activeAdhanKey = null;
          toast('تعذّر تشغيل الصوت. تفاعل مع الصفحة أولًا ثم أعد المحاولة.');
        }
      },
    );
    return true;
  },
  primeAlarmAudio,
  syncBackgroundKeepAlive,
  stopAdhan() {
    stopAdhanEverywhere();
  },
  previewTone(toneId) {
    // Explicit user preview replaces a manual/preview adhan, but
    // never interrupts a sounding prayer adhan.
    if (adhanGuard.isActive &&
        !String(activeAdhanKey || '').startsWith('prayer:')) {
      stopAdhanEverywhere();
    }
    stopAllAlarmSound();
    if (toneId === 'adhan') { ctx.playAdhan(true); return; }
    if (!tonePlayer.play(toneId, { volume: store.state.settings.alarmVolume })) {
      toast('تعذّر تشغيل النغمة على هذا الجهاز');
    }
  },
  stopTone() {
    if (adhanGuard.isActive &&
        !String(activeAdhanKey || '').startsWith('prayer:')) {
      stopAdhanEverywhere();
    }
    stopAllAlarmSound();
  },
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
  lastResumeAt = Date.now();
  validateAdhanOnResume(); // opening/returning is silent outside prayer time
  maybeReloadForServiceWorkerUpdate();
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
  const adhanKey = isTest ? 'test-adhan' : prayerAdhanKey(prayer);
  // User already stopped this prayer's adhan: no sound, no sheet,
  // no notification — nothing may restart it.
  if (!isTest && adhanGuard.isStopped(adhanKey)) return;
  const trigger = prayer.at.getTime() - minutesBefore * 60000;
  const tooLate = !isTest &&
    isTooLateToSound(trigger, Date.now(), ADHAN_LATE_TOLERANCE_MS);
  if (tooLate) {
    // Noticed long after its time (app was frozen/closed): cancel
    // silently and poison the key so catch-up cannot retry it.
    adhanGuard.stop(adhanKey);
    prearmedAudio.stop('adhan');
    if (prayerAdhanKey(armedPrayerAlert) === adhanKey) armedPrayerAlert = null;
    return;
  }
  const title = isTest
    ? '🔔 تجربة تنبيه الصلاة'
    : minutesBefore > 0
      ? `تبقّى ${Math.max(1, Math.ceil((prayer.at - Date.now()) / 60000))} دقائق على ${prayer.name}`
      : `حان وقت ${prayer.name}`;
  const body = `${prayer.name} — ${formatTimeInTz(settings.city.tz, prayer.at)} في ${settings.city.name}`;
  showSystemNotification(title, body, `prayer-${prayer.id || 'test'}`, alerts.vibrate);
  vibrateDevice(alerts.vibrate);
  showAdhanStopSheet(prayer, minutesBefore, isTest);
  if (!alerts.sound) {
    if (!isTest) render(true);
    return;
  }
  if (adhanGuard.isActive) {
    // Another adhan route already sounds (e.g. pre-armed slot became
    // audible on its own): never add a second one on top.
    if (!isTest) render(true);
    return;
  }
  if (!isTest) {
    const token = adhanGuard.begin('prearmed-adhan', adhanKey, {
      triggerAt: trigger, startedAt: Date.now(),
      toleranceMs: ADHAN_LATE_TOLERANCE_MS,
    });
    if (token && prearmedAudio.raise('adhan', settings.alarmVolume)) {
      // Already scheduled/started silently in advance; raising the
      // gain is the whole fire-time action.
      activeAdhanKey = adhanKey;
      silenceAdhanSources({ keepPrearmedKey: 'adhan' });
      registerAudioSource('adhan', 'الأذان', () => stopAllAudio());
      render(true);
      return;
    }
    if (token) adhanGuard.end(token);
    prearmedAudio.stop('adhan'); // cancel scheduled gain/pending arm
  }
  ctx.playAdhan(isTest, true, adhanKey, trigger);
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
      if (adhanGuard.isStopped(prayerAdhanKey({ id, at }))) continue;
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
  if (adhanGuard.isActive && activeAdhanKey !== state.adhanKey) return false;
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
    adhanKey: alarm.tone === 'adhan' ? `alarm:${alarm.id}:${due.key}` : null,
    adhanToken: null,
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
    if (isAlarmSoundActuallyPlaying()) return; // never stack a route
    if (manual) {
      state.soundMutedByUser = false;
      state.soundDeadline = Date.now() + 5 * 60 * 1000;
    }
    // Single-adhan lock: an adhan-tone alarm claims it; any alarm
    // yields while a prayer/manual adhan is sounding.
    if (state.adhanKey) {
      if (!adhanGuard.isCurrent(state.adhanToken)) {
        state.adhanToken = adhanGuard.begin('alarm', state.adhanKey, {
          explicit: manual, triggerAt: due.at.getTime(),
          startedAt: Date.now(), toleranceMs: ALARM_LATE_TOLERANCE_MS,
        });
        if (!state.adhanToken) return;
        activeAdhanKey = state.adhanKey;
      }
    } else if (adhanGuard.isActive) {
      return;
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
        if (state.adhanKey) {
          adhanGuard.stop(state.adhanKey);
          if (activeAdhanKey === state.adhanKey) activeAdhanKey = null;
        }
        stopAllAlarmSound();
      }, Math.max(0, state.soundDeadline - Date.now()));
    };
    const ringPrearmed = () => {
      registerAudioSource('tone', 'نغمة المنبه', () => stopAllAudio());
      armCapTimer();
    };
    silenceAdhanSources({ keepPrearmedKey: 'alarm' });
    if (prearmedAudio.raise('alarm', volume)) {
      ringPrearmed();
      return;
    }
    if (manual) await prearmedAudio.unlock();
    if (generation !== state.startGeneration || state.finished) return;
    if (prearmedAudio.isAudible('alarm')) { ringPrearmed(); return; }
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
    silenceAdhanSources();
    armCapTimer();

    if (toneFile && backgroundKeepAlive.playing) {
      const rang = await backgroundKeepAlive.playToneOverSession(toneFile, volume);
      if (generation !== state.startGeneration || state.finished) {
        if (rang) backgroundKeepAlive.stopTone();
        return;
      }
      if (rang) {
        registerAudioSource('tone', 'نغمة المنبه', () => stopAllAudio());
        return;
      }
    }
    if (generation !== state.startGeneration || state.finished) return;
    silenceAdhanSources();
    if (alarm.tone === 'adhan') {
      if (state.adhanToken) state.adhanToken.source = 'alarm-element';
      adhanAudio.loop = true;
      adhanAudio.muted = false;
      adhanAudio.volume = Math.min(1, volume || 1);
      try { adhanAudio.currentTime = 0; } catch { /* ignore */ }
      let attempt;
      try { attempt = adhanAudio.play(); } catch { attempt = null; }
      Promise.resolve(attempt).then(
        () => {
          if (generation !== state.startGeneration || state.finished ||
              !adhanGuard.isCurrent(state.adhanToken)) {
            intentionalAdhanPause = !adhanAudio.paused;
            try { adhanAudio.pause(); } catch { /* ignore */ }
            adhanAudio.loop = false;
            return;
          }
          adhanPrimed = true;
          registerAudioSource('adhan', 'الأذان', () => stopAllAudio());
        },
        () => {
          if (generation === state.startGeneration && !state.finished &&
              adhanGuard.isCurrent(state.adhanToken)) {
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
    if (state.adhanKey) {
      adhanGuard.stop(state.adhanKey);
      if (activeAdhanKey === state.adhanKey) activeAdhanKey = null;
    }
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
validateAdhanOnResume();
syncBackgroundKeepAlive();
setInterval(updateHeader, 30000);

// Service worker updates: a new version activates in the background
// (skipWaiting in sw.js), but skipWaiting + clients.claim do NOT
// reload the live page — a backgrounded PWA can keep running old
// JavaScript indefinitely, which is how adhan fixes failed to reach
// Omar's session. When a new worker takes control of a page that
// already had one, reload once (never while adhan/alarm sound is
// active, at most once a minute, no banner).
let swHadController = 'serviceWorker' in navigator &&
  Boolean(navigator.serviceWorker.controller);
let swUpdateReady = false;
function maybeReloadForServiceWorkerUpdate() {
  let lastReloadAt = 0;
  try {
    lastReloadAt = Number(sessionStorage.getItem('zad-sw-reload-at') || 0);
  } catch { /* storage blocked */ }
  if (!shouldReloadForServiceWorkerUpdate({
    hadController: swHadController, updateReady: swUpdateReady,
    audioActive: adhanIsAudible() || Boolean(ringingAlarmId),
    lastReloadAt, nowMs: Date.now(),
  })) return;
  try {
    sessionStorage.setItem('zad-sw-reload-at', String(Date.now()));
  } catch { /* storage blocked */ }
  location.reload();
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!swHadController) { swHadController = true; return; }
    swUpdateReady = true;
    validateAdhanOnResume();
    maybeReloadForServiceWorkerUpdate();
  });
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
