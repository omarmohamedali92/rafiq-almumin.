// Soft generated sounds for the adhkar/tasbih counter. No audio files:
// a short wooden-bead-like tick (sine fundamental + quiet harmonic through
// a low-pass filter) per tap, a gentle three-note chime on completion,
// and a lower, softer tick for undo. The tap itself is the user gesture
// that unlocks WebAudio on iPhone, so the context is created/resumed
// inside play(). Rapid taps stop the previous tick first, so sounds
// never stack up. stop() is wired into the app's global stop-all-audio.

const TAP_NOTES = [0, 2, 4, 7, 9]; // gentle pentatonic rise as you count

function clampVolume(volume) {
  const v = Number(volume);
  if (!Number.isFinite(v)) return 1;
  return Math.max(0.15, Math.min(1, v));
}

export class CounterSound {
  constructor({
    AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
  } = {}) {
    this.AudioContextCtor = AudioContextCtor;
    this.context = null;
    this.active = new Set(); // { osc, gain }
    this.generation = 0;
  }

  ensureContext() {
    if (this.context) return this.context;
    if (typeof this.AudioContextCtor !== 'function') return null;
    try { this.context = new this.AudioContextCtor(); } catch { return null; }
    return this.context;
  }

  stop() {
    this.generation += 1;
    const context = this.context;
    for (const node of this.active) {
      try {
        const now = context?.currentTime ?? 0;
        node.gain.gain.cancelScheduledValues?.(now);
        node.gain.gain.setValueAtTime?.(0.0001, now);
        node.osc.stop?.(now + 0.02);
      } catch { /* already ended */ }
    }
    this.active.clear();
  }

  // One soft bead tick. `step` nudges the pitch up a pentatonic scale.
  tick(context, { at, frequency, peak, duration }) {
    const filter = typeof context.createBiquadFilter === 'function'
      ? context.createBiquadFilter()
      : null;
    if (filter) {
      filter.type = 'lowpass';
      filter.frequency.value = 1900;
      filter.connect(context.destination);
    }
    const destination = filter || context.destination;
    for (const [ratio, level, decay] of [[1, 1, duration], [2.76, 0.32, duration * 0.55]]) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency * ratio;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * level), at + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + decay);
      osc.connect(gain);
      gain.connect(destination);
      const node = { osc, gain };
      this.active.add(node);
      osc.onended = () => this.active.delete(node);
      osc.start(at);
      osc.stop(at + decay + 0.05);
    }
  }

  // kind: 'tap' | 'complete' | 'undo'. count/target shape the tap pitch.
  play(kind = 'tap', { count = 1, volume = 1 } = {}) {
    const context = this.ensureContext();
    if (!context) return false;
    if (context.state === 'suspended') {
      // Called from the tap gesture, so resume is allowed on iPhone.
      try { context.resume()?.catch?.(() => {}); } catch { /* stays silent */ }
    }
    this.stop(); // never stack ticks on rapid taps
    const level = clampVolume(volume);
    const now = context.currentTime;
    try {
      if (kind === 'complete') {
        // Gentle rising chime: E5 -> G5 -> B5, soft and unhurried.
        [659.25, 783.99, 987.77].forEach((frequency, i) => {
          this.tick(context, {
            at: now + i * 0.11, frequency, peak: 0.11 * level, duration: 0.42,
          });
        });
      } else if (kind === 'undo') {
        this.tick(context, {
          at: now, frequency: 392, peak: 0.06 * level, duration: 0.09,
        });
      } else {
        const step = TAP_NOTES[Math.max(0, count - 1) % TAP_NOTES.length];
        const frequency = 587.33 * Math.pow(2, step / 12); // around D5
        this.tick(context, {
          at: now, frequency, peak: 0.12 * level, duration: 0.13,
        });
      }
    } catch {
      return false;
    }
    return true;
  }
}

const shared = new CounterSound();

export function playCounterSound(kind, options) {
  return shared.play(kind, options);
}

export function stopCounterSound() {
  shared.stop();
}
