// Bundled alarm-tone MP3 files (15 licensed recordings, see
// data/tone-sources.json). The 'adhan' tone is handled by the caller with
// the bundled CC0 recording. Preview plays once (capped); alarm ringing
// loops until stopped/snoozed by the caller.
//
// iPhone Safari/PWA autoplay rules are the reason this player is built the
// way it is: an HTMLAudioElement that was never played during a user
// gesture has its play() promise rejected when an alarm fires later, so
// the alarm used to appear silently. To avoid that:
//   * ONE persistent audio element is reused for every tone (creating a
//     fresh element at fire time loses any earlier unlock), and stop()
//     never clears its src (clearing/reloading can also drop the unlock).
//   * prime() is called from user gestures (saving/enabling/previewing an
//     alarm, any tap in the app): it plays the chosen tone muted for an
//     instant, which unlocks the element and preloads the file, and it
//     resumes a WebAudio context for the fallback below.
//   * If file playback still fails at fire time, playback is retried once
//     and then falls back to a WebAudio-generated beep pattern; if even
//     that cannot start, onFailure fires so the UI can ask the user to
//     tap a "play sound now" button (that tap is a gesture, so it works).

export const TONE_FILES = {
  'classic-clock': 'assets/tones/classic-clock.mp3',
  'mechanical-ring': 'assets/tones/mechanical-ring.mp3',
  'beep': 'assets/tones/beep.mp3',
  'electronic': 'assets/tones/electronic.mp3',
  'clock-ringing': 'assets/tones/clock-ringing.mp3',
  'rooster': 'assets/tones/rooster.mp3',
  'rooster-small': 'assets/tones/rooster-small.mp3',
  'reveille': 'assets/tones/reveille.mp3',
  'tower-bell': 'assets/tones/tower-bell.mp3',
  'old-phone': 'assets/tones/old-phone.mp3',
  'doorbell-classic': 'assets/tones/doorbell-classic.mp3',
  'doorbell-electronic': 'assets/tones/doorbell-electronic.mp3',
  'wind-chimes': 'assets/tones/wind-chimes.mp3',
  'morning-birds': 'assets/tones/morning-birds.mp3',
  'strong-alarm': 'assets/tones/strong-alarm.mp3',
};

function clampVolume(volume) {
  // Note: iOS Safari ignores HTMLAudioElement.volume (hardware buttons
  // rule); the clamp still matters on Android/desktop. Values above 1
  // from the settings slider therefore cap at full volume here.
  return Math.max(0.05, Math.min(1, Number(volume) || 1));
}

export class TonePlayer {
  constructor({
    onStateChange,
    onFailure,
    AudioCtor = globalThis.Audio,
    AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
  } = {}) {
    this.AudioCtor = AudioCtor;
    this.AudioContextCtor = AudioContextCtor;
    this.audio = null; // the single persistent element, created lazily
    this.currentFile = null;
    this.unlocked = false; // element has played during a user gesture
    this.primedFile = null;
    this.timer = null;
    this.fallbackTimer = null;
    this.audioContext = null;
    this.generation = 0; // invalidates stale async playback attempts
    this.playingTone = null;
    this.soundPlaying = false; // confirmed audible playback, not just attempted
    this.onStateChange = onStateChange || null;
    this.onFailure = onFailure || null;
  }

  get playing() { return Boolean(this.playingTone); }
  // True only when sound is genuinely coming out: the element is not
  // paused (iOS can pause it in the background) or the fallback beep
  // timer is running on a live context. Retry logic relies on this.
  get isSoundPlaying() {
    if (this.fallbackTimer) return this.audioContext?.state === 'running';
    return Boolean(this.soundPlaying && this.audio &&
      !this.audio.paused && !this.audio.ended);
  }
  notify() { this.onStateChange?.(this.playing); }

  ensureAudio() {
    if (this.audio) return this.audio;
    if (typeof this.AudioCtor !== 'function') return null;
    const audio = new this.AudioCtor();
    audio.preload = 'auto';
    audio.addEventListener?.('ended', () => {
      if (this.audio === audio && this.playingTone && !audio.loop) this.stop();
    });
    audio.addEventListener?.('error', () => {
      if (this.audio === audio && this.playingTone && !this.fallbackTimer) {
        this.soundPlaying = false;
        this.handlePlaybackFailure(this.generation);
      }
    });
    audio.addEventListener?.('playing', () => {
      if (this.audio === audio && this.playingTone) this.soundPlaying = true;
    });
    audio.addEventListener?.('pause', () => {
      // iOS may pause the element when the app backgrounds; that is not
      // audible ringing even though playingTone is still set.
      if (this.audio === audio && !this.fallbackTimer) this.soundPlaying = false;
    });
    this.audio = audio;
    return audio;
  }

  ensureContext() {
    if (this.audioContext) return this.audioContext;
    if (typeof this.AudioContextCtor !== 'function') return null;
    try { this.audioContext = new this.AudioContextCtor(); } catch { return null; }
    return this.audioContext;
  }

  // Call from a user gesture. Unlocks the persistent element with the
  // chosen tone (muted, so nothing is heard) and resumes the fallback
  // WebAudio context. Safe to call repeatedly; no-ops once primed.
  async prime(toneId) {
    const context = this.ensureContext();
    if (context?.state === 'suspended') {
      try { await context.resume(); } catch { /* stays suspended */ }
    }
    const file = TONE_FILES[toneId];
    if (!file || this.playing) return this.unlocked;
    if (this.unlocked && this.primedFile === file) return true;
    const audio = this.ensureAudio();
    if (!audio) return false;
    const generation = this.generation;
    try {
      if (this.currentFile !== file) {
        audio.src = file;
        this.currentFile = file;
      }
      audio.loop = false;
      audio.muted = true;
      audio.volume = 0;
      await audio.play?.();
      this.unlocked = true;
      this.primedFile = file;
      // A real playback may have started while priming (e.g. the same tap
      // then pressed preview): never pause/reset that playback.
      if (generation === this.generation && !this.playing) {
        audio.pause();
        try { audio.currentTime = 0; } catch { /* not seekable yet */ }
      }
      return true;
    } catch {
      return false;
    } finally {
      audio.muted = false;
    }
  }

  // Warm the cache/decoder for a tone without playing it. Never touches
  // the element while something is ringing.
  preload(toneId) {
    const file = TONE_FILES[toneId];
    if (!file || this.playing) return false;
    const audio = this.ensureAudio();
    if (!audio) return false;
    if (this.currentFile !== file) {
      audio.src = file;
      this.currentFile = file;
      audio.load?.();
    }
    return true;
  }

  play(toneId, { loop = false, volume = 1 } = {}) {
    const file = TONE_FILES[toneId];
    if (!file) return false;
    const audio = this.ensureAudio();
    if (!audio) {
      // No audio element support at all: go straight to the beep fallback.
      this.beginFallback(toneId, { loop, volume });
      return true;
    }
    this.stopPlaybackOnly();
    const generation = ++this.generation;
    this.soundPlaying = false;
    this.playingTone = toneId;
    this.notify();
    if (this.currentFile !== file) {
      audio.src = file;
      this.currentFile = file;
    }
    audio.loop = loop;
    audio.muted = false;
    audio.volume = clampVolume(volume);
    try { audio.currentTime = 0; } catch { /* not seekable yet */ }
    this.attemptPlay(generation, { loop, volume, retriesLeft: 1 });
    if (!loop) this.timer = setTimeout(() => this.stop(), 15000); // preview cap
    return true;
  }

  // Ring the generated beep pattern directly (e.g. the adhan file failed).
  playFallback({ loop = false, volume = 1 } = {}) {
    this.stopPlaybackOnly();
    ++this.generation;
    this.beginFallback('fallback', { loop, volume });
    return true;
  }

  attemptPlay(generation, { loop, volume, retriesLeft }) {
    const audio = this.audio;
    let attempt;
    try {
      attempt = audio.play?.();
    } catch {
      this.handlePlaybackFailure(generation, { loop, volume, retriesLeft });
      return;
    }
    if (attempt?.then) {
      attempt.then(
        () => {
          if (generation === this.generation) {
            this.unlocked = true;
            this.soundPlaying = true;
          } else if (!this.playingTone) {
            // Stopped while play() was pending and it just started:
            // silence it instead of leaving a tone nobody can stop.
            this.soundPlaying = false;
            try { audio.pause(); } catch { /* ignore */ }
          }
        },
        () => this.handlePlaybackFailure(generation, { loop, volume, retriesLeft }),
      );
    } else {
      this.unlocked = true;
      this.soundPlaying = true;
    }
  }

  handlePlaybackFailure(generation, options = {}) {
    if (generation !== this.generation || !this.playingTone) return;
    this.soundPlaying = false;
    const { loop = false, volume = 1, retriesLeft = 0 } = options;
    if (retriesLeft > 0 && this.audio) {
      // One retry after a reload: covers a half-loaded/precache-miss file.
      try { this.audio.load?.(); } catch { /* ignore */ }
      this.attemptPlay(generation, { loop, volume, retriesLeft: retriesLeft - 1 });
      return;
    }
    this.beginFallback(this.playingTone, { loop, volume });
  }

  async beginFallback(toneId, { loop = false, volume = 1 } = {}) {
    const generation = this.generation;
    this.playingTone = toneId;
    this.notify();
    const context = this.ensureContext();
    if (context?.state === 'suspended') {
      try { await context.resume(); } catch { /* stays suspended */ }
    }
    if (generation !== this.generation) return; // stopped meanwhile
    if (!context || context.state !== 'running') {
      this.soundPlaying = false;
      this.playingTone = null;
      this.notify();
      this.onFailure?.(toneId);
      return;
    }
    const beep = () => this.beepPattern(context, clampVolume(volume));
    beep();
    this.soundPlaying = true;
    clearInterval(this.fallbackTimer);
    this.fallbackTimer = setInterval(beep, 2000);
    if (!loop) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.stop(), 4500); // preview-length
    }
  }

  beepPattern(context, volume) {
    const start = context.currentTime;
    [880, 880, 1174.66].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      const at = start + index * 0.28;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.05, volume * 0.5), at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.25);
    });
  }

  stopPlaybackOnly() {
    this.soundPlaying = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.fallbackTimer) { clearInterval(this.fallbackTimer); this.fallbackTimer = null; }
    if (this.audio) {
      try { this.audio.pause(); } catch { /* ignore */ }
      // Deliberately keep src loaded: clearing it can drop the iOS
      // unlock and forces a reload at the next alarm.
    }
  }

  stop() {
    ++this.generation;
    this.stopPlaybackOnly();
    if (this.audio) {
      try { this.audio.currentTime = 0; } catch { /* ignore */ }
      this.audio.loop = false;
      this.audio.muted = false;
    }
    if (this.playingTone) { this.playingTone = null; this.notify(); }
  }
}
