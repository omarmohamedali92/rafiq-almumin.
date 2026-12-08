// Opt-in background keep-alive for ordinary alarms.
//
// iOS suspends JavaScript timers in a backgrounded PWA, so an alarm set
// for a few minutes ahead may not fire until the user re-enters the app.
// A looping, effectively inaudible audio element keeps an audio session
// alive, which makes iOS much less likely to freeze the page while an
// alarm is pending. This is a mitigation, not a guarantee: force-closing
// the app, iOS reclaiming it, or a locked phone can still prevent the
// ring (that needs server Web Push or a native app). The UI says so.
//
// The loop asset (assets/keepalive.wav) is generated locally: a 2-second
// 440 Hz tone at about -60 dBFS — nonzero so the session is real audio,
// far too quiet to hear. One persistent element is reused; start() is
// idempotent so rapid state changes never stack loops.

import { nextAlarmOccurrence } from './alarms.js';

export const KEEPALIVE_SRC = 'assets/keepalive.wav';

// Battery balance: the loop runs only when the next enabled alarm is
// within this window, never indefinitely for an alarm tomorrow. The
// trade-off is stated in the UI: if the app is backgrounded (and frozen)
// before the window starts, nothing can start the loop later, so the
// user should open the app once within the window before relying on it.
export const KEEPALIVE_WINDOW_MS = 2 * 60 * 60 * 1000;

// Pure decision: run only when the user opted in AND the next ordinary
// alarm (snooze counts) falls inside the keep-alive window.
export function shouldRunBackgroundKeepAlive(settings, alarms, now = Date.now()) {
  if (!settings?.alarmBackgroundMode) return false;
  if (!Array.isArray(alarms)) return false;
  const nowDate = new Date(now);
  return alarms.some((alarm) => {
    const at = nextAlarmOccurrence(alarm, nowDate);
    return at && at.getTime() - now <= KEEPALIVE_WINDOW_MS;
  });
}

export class BackgroundKeepAlive {
  constructor({
    AudioCtor = globalThis.Audio,
    mediaSession = globalThis.navigator?.mediaSession,
    MediaMetadataCtor = globalThis.MediaMetadata,
    src = KEEPALIVE_SRC,
    onExternalStop = null,
  } = {}) {
    this.AudioCtor = AudioCtor;
    this.mediaSession = mediaSession || null;
    this.MediaMetadataCtor = MediaMetadataCtor;
    this.src = src;
    this.onExternalStop = onExternalStop;
    this.audio = null; // single persistent element, created lazily
    this.desired = false; // caller wants the session running
    this.suspended = false; // paused for real audio (adhan/tone/recitation)
    this.playing = false;
    this.generation = 0; // invalidates stale async play() attempts
  }

  ensureAudio() {
    if (this.audio) return this.audio;
    if (typeof this.AudioCtor !== 'function') return null;
    const audio = new this.AudioCtor();
    audio.src = this.src;
    audio.loop = true;
    audio.preload = 'auto';
    // The file itself is near-silent; keep element volume low too (iOS
    // ignores it, other platforms honor it). Never muted: a muted element
    // may not hold an audio session at all.
    audio.muted = false;
    audio.volume = 0.01;
    audio.addEventListener?.('pause', () => {
      if (this.audio === audio) this.playing = false;
    });
    audio.addEventListener?.('error', () => {
      if (this.audio === audio) this.playing = false;
    });
    this.audio = audio;
    return audio;
  }

  setMediaSession(state) {
    if (!this.mediaSession) return;
    try {
      if (state === 'playing' && typeof this.MediaMetadataCtor === 'function') {
        this.mediaSession.metadata = new this.MediaMetadataCtor({
          title: 'رفيق المؤمن',
          artist: 'وضع عمل المنبه في الخلفية',
          album: 'المنبهات العادية',
        });
      }
      this.mediaSession.playbackState = state;
      if (typeof this.mediaSession.setActionHandler === 'function') {
        // Pausing from the lock screen / control center means stop: do
        // not fight the user by restarting behind their back.
        this.mediaSession.setActionHandler('pause', () => {
          this.stop();
          this.onExternalStop?.();
        });
        this.mediaSession.setActionHandler('play', () => {
          if (this.desired) this.start();
        });
      }
    } catch { /* Media Session is best-effort */ }
  }

  // Idempotent. Returns true when a play attempt is running/started.
  // Safe to call repeatedly and from non-gesture contexts: a rejected
  // play() (autoplay policy) just leaves desired=true for the next
  // user gesture to retry.
  start() {
    this.desired = true;
    if (this.suspended) return false;
    const audio = this.ensureAudio();
    if (!audio) return false;
    if (this.playing && !audio.paused) return true;
    const generation = ++this.generation;
    let attempt;
    try {
      attempt = audio.play?.();
    } catch {
      this.playing = false;
      return false;
    }
    if (attempt?.then) {
      attempt.then(
        () => {
          if (generation !== this.generation) return;
          this.playing = true;
          this.setMediaSession('playing');
        },
        () => {
          if (generation !== this.generation) return;
          this.playing = false; // will retry on the next gesture/sync
        },
      );
    } else {
      this.playing = true;
      this.setMediaSession('playing');
    }
    return true;
  }

  // Pause while real audio (adhan, alarm tone, recitation) plays so the
  // keep-alive never competes with it; resume() restarts if still desired.
  suspend() {
    this.suspended = true;
    ++this.generation;
    this.playing = false;
    try { this.audio?.pause(); } catch { /* already paused */ }
    this.setMediaSession('paused');
  }

  resume() {
    this.suspended = false;
    if (this.desired) return this.start();
    return false;
  }

  stop() {
    this.desired = false;
    this.suspended = false;
    ++this.generation;
    this.playing = false;
    try { this.audio?.pause(); } catch { /* already paused */ }
    this.setMediaSession('none');
  }
}
