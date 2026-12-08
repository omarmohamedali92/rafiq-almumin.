// Bundled alarm-tone MP3 files (15 licensed recordings, see
// data/tone-sources.json). The 'adhan' tone is handled by the caller with
// the bundled CC0 recording. Preview plays once (capped); alarm ringing
// loops until stopped/snoozed by the caller.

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

export class TonePlayer {
  constructor({ onStateChange, AudioCtor = globalThis.Audio } = {}) {
    this.AudioCtor = AudioCtor;
    this.audio = null;
    this.timer = null;
    this.playingTone = null;
    this.onStateChange = onStateChange || null;
  }

  get playing() { return Boolean(this.playingTone); }
  notify() { this.onStateChange?.(this.playing); }

  play(toneId, { loop = false, volume = 1 } = {}) {
    this.stop();
    const file = TONE_FILES[toneId];
    if (!file || typeof this.AudioCtor !== 'function') return false;
    const audio = new this.AudioCtor(file);
    audio.loop = loop;
    audio.volume = Math.max(0.05, Math.min(1, Number(volume) || 1));
    this.audio = audio;
    this.playingTone = toneId;
    const done = () => { if (this.audio === audio) this.stop(); };
    audio.addEventListener?.('ended', done);
    audio.addEventListener?.('error', done);
    const attempt = audio.play?.();
    if (attempt?.catch) attempt.catch(done);
    this.notify();
    if (!loop) this.timer = setTimeout(done, 15000); // preview cap
    return true;
  }

  stop() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.audio) {
      try { this.audio.pause(); this.audio.removeAttribute?.('src'); this.audio.load?.(); } catch { /* ignore */ }
      this.audio = null;
    }
    if (this.playingTone) { this.playingTone = null; this.notify(); }
  }
}
