// Opt-in background keep-alive for ordinary alarms and prayer adhan.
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
// Prayer adhan uses a shorter window to balance battery: the session
// starts about 30 minutes before the alert (including minutes-before),
// rather than running for hours between prayers.
export const PRAYER_KEEPALIVE_WINDOW_MS = 30 * 60 * 1000;

// Pure decision: run only when the user opted in AND either the next
// ordinary alarm (snooze counts) falls inside its 2-hour window, or
// the next prayer alert (passed by the caller only when prayer alerts
// and adhan sound are enabled) falls inside its 30-minute window.
export function shouldRunBackgroundKeepAlive(
  settings, alarms, now = Date.now(), nextPrayerAlertAt = null,
) {
  if (!settings?.alarmBackgroundMode) return false;
  if (Number.isFinite(nextPrayerAlertAt) &&
      nextPrayerAlertAt > now &&
      nextPrayerAlertAt - now <= PRAYER_KEEPALIVE_WINDOW_MS) return true;
  if (!Array.isArray(alarms)) return false;
  const nowDate = new Date(now);
  return alarms.some((alarm) => {
    const at = nextAlarmOccurrence(alarm, nowDate);
    return at && at.getTime() > now && at.getTime() - now <= KEEPALIVE_WINDOW_MS;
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
    this.tonePlaying = false; // alarm tone is ringing through this element
    this.toneFile = null; // which file the tone route carries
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
          artist: 'وضع عمل المنبه والأذان في الخلفية',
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
    if (this.tonePlaying) return true; // alarm is ringing through us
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
          if (generation !== this.generation) {
            // Stopped while play() was pending: the element may have
            // just started sounding — silence it, never leave it on.
            if (!this.tonePlaying) { try { audio.pause(); } catch { /* ignore */ } }
            return;
          }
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

  get isTonePlaying() {
    return Boolean(this.tonePlaying && this.audio &&
      !this.audio.paused && !this.audio.ended);
  }

  // Ring an alarm tone through THIS already-playing element. On iOS a
  // fresh/separate element's play() at fire time can be rejected even
  // when primed, and pausing this element first can collapse the audio
  // session that kept the app alive — Omar's test: notification arrived
  // in the background but no sound at all. Swapping the src of the
  // element that is already playing keeps the same live session, so
  // the tone starts automatically with no user action. Returns false
  // (and restores the near-silent loop) if playback is rejected, so the
  // caller can fall back to the normal tone player.
  async playToneOverSession(file, volume = 1) {
    const audio = this.ensureAudio();
    if (!audio || !file) return false;
    if (!this.playing || audio.paused) return false; // no live session to reuse
    const generation = ++this.generation;
    try {
      audio.src = file;
      audio.loop = true;
      audio.muted = false;
      audio.volume = Math.max(0.05, Math.min(1, Number(volume) || 1));
      try { audio.currentTime = 0; } catch { /* not seekable yet */ }
      await audio.play?.();
      if (generation !== this.generation) {
        // Stopped while the tone play() was pending: it may now be
        // sounding the loud tone — reset to the silent loop asset.
        this.tonePlaying = false;
        this.toneFile = null;
        audio.src = this.src;
        audio.volume = 0.01;
        try { audio.pause(); } catch { /* ignore */ }
        return false;
      }
      this.tonePlaying = true;
      this.toneFile = file;
      this.playing = true;
      this.setMediaSession('playing');
      return true;
    } catch {
      if (generation === this.generation) {
        this.tonePlaying = false;
        this.toneFile = null;
        this.restoreKeepAliveLoop();
      }
      return false;
    }
  }

  // Back from alarm tone to the near-silent loop (if still desired).
  restoreKeepAliveLoop() {
    const audio = this.ensureAudio();
    if (!audio) return;
    this.tonePlaying = false;
    this.toneFile = null;
    audio.src = this.src;
    audio.loop = true;
    audio.muted = false;
    audio.volume = 0.01;
    if (this.desired && !this.suspended) {
      this.playing = false;
      this.start();
    } else {
      this.playing = false;
      try { audio.pause(); } catch { /* already paused */ }
    }
  }

  stopTone() {
    ++this.generation; // cancel any pending playToneOverSession
    if (this.tonePlaying) this.restoreKeepAliveLoop();
    else if (this.audio && this.audio.src && !String(this.audio.src).endsWith(this.src)) {
      // A tone src was swapped in but playback had not confirmed:
      // reset so nothing loud can start later.
      this.toneFile = null;
      this.audio.src = this.src;
      this.audio.volume = 0.01;
      try { this.audio.pause(); } catch { /* ignore */ }
    }
  }

  // Pause while real audio (adhan, recitation, previews) plays so the
  // keep-alive never competes with it; resume() restarts if still desired.
  // Never pauses while the alarm tone itself is ringing through this
  // element — that would silence the alarm.
  suspend() {
    if (this.tonePlaying) return;
    this.suspended = true;
    ++this.generation;
    this.playing = false;
    try { this.audio?.pause(); } catch { /* already paused */ }
    this.setMediaSession('paused');
  }

  resume() {
    this.suspended = false;
    if (this.tonePlaying) return true;
    if (this.desired) return this.start();
    return false;
  }

  stop() {
    this.desired = false;
    this.suspended = false;
    ++this.generation;
    this.playing = false;
    if (this.tonePlaying && this.audio) {
      // Reset to the keep-alive asset so a later start() is near-silent,
      // never a leftover loud alarm tone.
      this.tonePlaying = false;
      this.toneFile = null;
      this.audio.src = this.src;
      this.audio.volume = 0.01;
    }
    try { this.audio?.pause(); } catch { /* already paused */ }
    this.setMediaSession('none');
  }
}
