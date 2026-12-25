// Pre-armed WebAudio ringing for background alarm / prayer adhan.
//
// Omar's iPhone test showed the previous approach still failed: the
// notification arrived in the background, but starting/swapping audio
// at fire time produced no sound. This module therefore prepares the
// sound BEFORE the event, while the app is in the foreground or kept
// alive by the near-silent keep-alive session:
//
//   * The AudioContext is created/resumed from a user gesture.
//   * The tone/adhan file is fetched locally and decoded once.
//   * An alarm tone starts looping immediately through a near-zero
//     gain. At fire time nothing new is played or started; the gain
//     is simply raised (the raise is also scheduled on the audio
//     clock in advance, so it can happen even if a JS timer is late).
//   * The adhan must start from its beginning, so its buffer source
//     is scheduled in advance for the exact alert instant, with a
//     near-silent graph-keeper loop running until it finishes. Again,
//     no play()/start() call is needed at fire time.
//
// This is still a mitigation, not a guarantee: iOS can suspend the
// context, the silent switch can mute it, and a force-closed app or
// locked phone may prevent sound. Callers keep element fallbacks and
// the retry-on-return safety net.

export const ALARM_ARM_WINDOW_MS = 15 * 60 * 1000;
export const PRAYER_ARM_WINDOW_MS = 30 * 60 * 1000;
export const NEAR_ZERO_GAIN = 0.0001;
// Never sound late: iOS can freeze the AudioContext (and its clock)
// while backgrounded, so a source scheduled for 12:21 can otherwise
// start audibly when the app is reopened at 13:43. If the trigger
// passed by more than the tolerance before playback was confirmed
// audible on time, the slot is cancelled silently instead.
export const ADHAN_LATE_TOLERANCE_MS = 2 * 60 * 1000;
export const ALARM_LATE_TOLERANCE_MS = 5 * 60 * 1000;

export function isTooLateToSound(atMs, nowMs, toleranceMs) {
  return Number.isFinite(atMs) && nowMs - atMs > toleranceMs;
}

export function shouldArmAt(atMs, nowMs, windowMs) {
  return Number.isFinite(atMs) && atMs > nowMs && atMs - nowMs <= windowMs;
}

export function isAdhanFile(file) {
  return typeof file === 'string' && file.endsWith('adhan.mp3');
}

function clampVolume(volume) {
  return Math.max(0.05, Math.min(1, Number(volume) || 1));
}

export class PrearmedAudio {
  constructor({
    AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
    fetchFn = globalThis.fetch?.bind(globalThis),
    onEnded = null,
    onAudible = null,
    nowFn = () => Date.now(),
  } = {}) {
    this.AudioContextCtor = AudioContextCtor;
    this.fetchFn = fetchFn;
    this.onEnded = onEnded;
    this.onAudible = onAudible;
    this.nowFn = nowFn;
    this.context = null;
    this.buffers = new Map(); // file -> Promise<AudioBuffer>
    this.slots = new Map(); // key -> armed slot
    this.pending = new Map(); // key -> { signature, promise, file }
    // Per-key generation: stop() bumps it, so an arm() still decoding
    // when the user stops can never start sound afterwards.
    this.generations = new Map();
    this.lastError = null;
  }

  ensureContext() {
    if (this.context) return this.context;
    if (typeof this.AudioContextCtor !== 'function') return null;
    try {
      this.context = new this.AudioContextCtor();
      this.context.onstatechange = () => this.handleContextState();
    } catch {
      return null;
    }
    return this.context;
  }

  get contextRunning() {
    return this.context?.state === 'running';
  }

  // Call from a user gesture. Creating/resuming here is what allows
  // the later background gain raise to be audible.
  async unlock() {
    const context = this.ensureContext();
    if (!context) return false;
    // Cancel stale slots BEFORE resuming: resuming a frozen context
    // is exactly what would make a long-past adhan/alarm audible.
    // On resume even a slot confirmed on time is cancelled once its
    // trigger is older than the tolerance: it froze mid-sound and
    // must not continue at an arbitrary later time.
    this.pruneStale(this.nowFn(), { onResume: true });
    if (context.state === 'suspended' || context.state === 'interrupted') {
      try { await context.resume(); } catch { /* retry on next gesture */ }
    }
    this.checkAudible();
    return this.contextRunning;
  }

  handleContextState() {
    if (!this.contextRunning) return;
    this.pruneStale(this.nowFn(), { onResume: true });
    this.checkAudible();
  }

  // Drop slots whose trigger passed long ago without playback ever
  // being confirmed audible on time (context was frozen), and slots
  // whose sound would already have ended. Returns stopped keys.
  pruneStale(nowMs = this.nowFn(), { onResume = false } = {}) {
    const stopped = [];
    for (const slot of [...this.slots.values()]) {
      const endedAt = !slot.loop && slot.duration > 0
        ? slot.at + slot.duration * 1000 : null;
      // Periodic prune keeps a confirmed on-time adhan playing in the
      // foreground past the tolerance. Resume prune does not: a slot
      // that froze and would only continue now, long after its
      // trigger, is cancelled even if it once started on time. The
      // same applies to a looping alarm tone past its 5-minute cap.
      const staleOnResume = onResume &&
        isTooLateToSound(slot.at, nowMs, slot.lateToleranceMs);
      if (staleOnResume ||
          (isTooLateToSound(slot.at, nowMs, slot.lateToleranceMs) &&
          !slot.confirmedOnTime) ||
          (endedAt !== null && nowMs > endedAt + slot.lateToleranceMs)) {
        this.stop(slot.key);
        stopped.push(slot.key);
      }
    }
    return stopped;
  }

  // Mark slots that have become audible (scheduled start reached
  // while the context runs) and notify once, so the UI can show its
  // in-context stop control even without a JS fire-time handler.
  checkAudible(nowMs = this.nowFn()) {
    this.pruneStale(nowMs);
    if (!this.contextRunning) return;
    // Hard single-adhan invariant: if both slots somehow carry the
    // adhan file and both reached their trigger, keep only the
    // earliest and silence the other before notifying.
    const audibleAdhans = [...this.slots.values()]
      .filter((slot) => isAdhanFile(slot.file) && nowMs >= slot.at)
      .sort((a, b) => a.at - b.at);
    for (const extra of audibleAdhans.slice(1)) this.stop(extra.key);
    for (const slot of [...this.slots.values()]) {
      if (nowMs < slot.at || slot.audibleNotified) continue;
      if (!isTooLateToSound(slot.at, nowMs, slot.lateToleranceMs)) {
        slot.confirmedOnTime = true;
      }
      slot.audible = true;
      slot.audibleNotified = true;
      this.onAudible?.(slot.key);
    }
  }

  async decode(file) {
    if (!this.buffers.has(file)) {
      const promise = (async () => {
        if (typeof this.fetchFn !== 'function') throw new Error('fetch unavailable');
        const response = await this.fetchFn(file);
        if (response && response.ok === false) throw new Error(`fetch ${file} failed`);
        const data = await response.arrayBuffer();
        const context = this.ensureContext();
        if (!context) throw new Error('AudioContext unavailable');
        // Promise form in modern Safari/Chrome; callback form as a
        // fallback for older WebKit.
        const decoded = context.decodeAudioData(data);
        if (decoded?.then) return decoded;
        return new Promise((resolve, reject) => {
          context.decodeAudioData(data, resolve, reject);
        });
      })();
      this.buffers.set(file, promise);
      // A failed decode must not poison later attempts.
      promise.catch(() => {
        if (this.buffers.get(file) === promise) this.buffers.delete(file);
      });
    }
    return this.buffers.get(file);
  }

  isArmed(key, file = null) {
    const slot = this.slots.get(key);
    return Boolean(slot && (!file || slot.file === file));
  }

  slotFile(key) {
    return this.slots.get(key)?.file || this.pending.get(key)?.file || null;
  }

  slotInfo(key) {
    const slot = this.slots.get(key);
    if (!slot) return null;
    return {
      file: slot.file, at: slot.at, loop: slot.loop,
      audible: slot.audible, confirmedOnTime: slot.confirmedOnTime,
    };
  }

  // Silence every slot/pending arm carrying the adhan file, whichever
  // key it hides under (prayer slot or ordinary-alarm slot).
  stopAdhanSlots(exceptKey = null) {
    for (const key of [...this.slots.keys(), ...this.pending.keys()]) {
      if (key !== exceptKey && isAdhanFile(this.slotFile(key))) this.stop(key);
    }
  }

  isAudible(key) {
    const slot = this.slots.get(key);
    if (!slot || !this.contextRunning) return false;
    const nowMs = this.nowFn();
    if (!slot.loop && slot.duration > 0 &&
        nowMs > slot.at + slot.duration * 1000) return false;
    // A scheduled adhan becomes audible at `at` even if no JS
    // fire-time handler ran to call raise().
    return Boolean(slot.audible || nowMs >= slot.at);
  }

  isReady(key) {
    return this.isArmed(key) && this.contextRunning;
  }

  // Arm one slot. Alarm tones loop silently from now; the adhan is
  // scheduled to start at `at`. Returns true only when the buffer is
  // decoded, the source is started/scheduled, and the context runs.
  async arm({ key, file, at, loop = false, volume = 1, lateToleranceMs = null }) {
    if (!key || !file || !Number.isFinite(at)) return false;
    this.pruneStale();
    const signature = `${file}|${at}|${loop ? 1 : 0}`;
    const existing = this.slots.get(key);
    if (existing?.signature === signature) {
      existing.volume = clampVolume(volume);
      if (!existing.audible) this.scheduleGain(existing);
      return this.contextRunning;
    }
    const pending = this.pending.get(key);
    if (pending?.signature === signature) return pending.promise;

    const generation = this.generations.get(key) || 0;
    const promise = this.armNow({
      key, file, at, loop, volume, signature, lateToleranceMs, generation,
    });
    this.pending.set(key, { signature, promise, file });
    try {
      return await promise;
    } finally {
      if (this.pending.get(key)?.promise === promise) this.pending.delete(key);
    }
  }

  async armNow({ key, file, at, loop, volume, signature, lateToleranceMs, generation }) {
    const cancelled = () =>
      (this.generations.get(key) || 0) !== generation ||
      (this.pending.get(key) && this.pending.get(key).signature !== signature);
    try {
      const context = this.ensureContext();
      if (!context) return false;
      // armNow may resume the context itself; resume-prune first so
      // that resume cannot make a stale slot audible.
      this.pruneStale(this.nowFn(), { onResume: true });
      if (cancelled()) return false;
      if (!this.contextRunning) {
        try { await context.resume(); } catch { /* checked below */ }
      }
      if (cancelled()) return false;
      const buffer = await this.decode(file);
      // The event may have been changed/cancelled/stopped while
      // decoding: a stop() during decode must win, always.
      if (cancelled()) return false;
      const tolerance = lateToleranceMs ??
        (loop ? ALARM_LATE_TOLERANCE_MS : ADHAN_LATE_TOLERANCE_MS);
      if (isTooLateToSound(at, this.nowFn(), tolerance)) return false;

      this.stopSlot(key);
      const gain = context.createGain();
      gain.gain.value = NEAR_ZERO_GAIN;
      gain.connect(context.destination);

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = Boolean(loop);
      source.connect(gain);

      const slot = {
        key, file, at, loop: Boolean(loop), signature,
        volume: clampVolume(volume), source, gain,
        keeper: null, keeperGain: null, audible: false,
        lateToleranceMs: tolerance, confirmedOnTime: false,
        audibleNotified: false,
        duration: Number(buffer.duration) || 0,
      };
      this.slots.set(key, slot);

      if (loop) {
        // Already rendering silently before the alarm; fire time only
        // raises the gain.
        source.start(0);
        this.scheduleGain(slot);
      } else {
        // Adhan: schedule the actual start in advance so it begins
        // from the first word. A near-silent keeper loop keeps the
        // audio graph rendering until then.
        slot.keeper = this.makeKeeper(context);
        const delaySeconds = Math.max(0, (at - this.nowFn()) / 1000);
        const startAt = context.currentTime + delaySeconds;
        gain.gain.setValueAtTime(slot.volume, startAt);
        source.start(startAt);
        source.onended = () => {
          if (this.slots.get(key) !== slot) return;
          this.stopSlot(key);
          this.onEnded?.(key);
        };
      }
      this.lastError = null;
      return this.contextRunning;
    } catch (error) {
      this.lastError = error;
      return false;
    }
  }

  makeKeeper(context) {
    try {
      const length = Math.max(1, Math.floor(context.sampleRate || 44100));
      const buffer = context.createBuffer(1, length, context.sampleRate || 44100);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.sin((2 * Math.PI * 440 * i) / (context.sampleRate || 44100)) * 0.001;
      }
      const gain = context.createGain();
      gain.gain.value = 0.01;
      gain.connect(context.destination);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(gain);
      source.start(0);
      return { source, gain };
    } catch {
      return null;
    }
  }

  scheduleGain(slot) {
    const context = this.context;
    if (!context || !slot.loop) return;
    const delaySeconds = Math.max(0, (slot.at - this.nowFn()) / 1000);
    const fireAt = context.currentTime + delaySeconds;
    const param = slot.gain.gain;
    param.cancelScheduledValues?.(context.currentTime);
    param.setValueAtTime(NEAR_ZERO_GAIN, context.currentTime);
    param.setValueAtTime(NEAR_ZERO_GAIN, fireAt);
    // Short ramp avoids a click while still sounding immediately.
    if (param.linearRampToValueAtTime) {
      param.linearRampToValueAtTime(slot.volume, fireAt + 0.05);
    } else {
      param.setValueAtTime(slot.volume, fireAt);
    }
  }

  // Fire-time action: raise gain only. No play(), no source.start().
  raise(key, volume = null) {
    const slot = this.slots.get(key);
    if (!slot) return false;
    const nowMs = this.nowFn();
    if (isTooLateToSound(slot.at, nowMs, slot.lateToleranceMs) &&
        !slot.confirmedOnTime) {
      this.stop(key); // never sound late
      return false;
    }
    if (!this.contextRunning) return false;
    if (isAdhanFile(slot.file)) this.stopAdhanSlots(key);
    if (nowMs >= slot.at) slot.confirmedOnTime = true;
    if (volume != null) slot.volume = clampVolume(volume);
    const now = this.context.currentTime;
    const param = slot.gain.gain;
    param.cancelScheduledValues?.(now);
    param.setValueAtTime(slot.volume, now);
    slot.audible = true;
    if (nowMs >= slot.at && !slot.audibleNotified) {
      slot.audibleNotified = true;
      this.onAudible?.(key);
    }
    return true;
  }

  // Public stop: also cancels any pending arm for the key, so sound
  // cannot start after the user stopped it.
  stop(key) {
    this.generations.set(key, (this.generations.get(key) || 0) + 1);
    this.pending.delete(key);
    return this.stopSlot(key);
  }

  stopSlot(key) {
    const slot = this.slots.get(key);
    if (!slot) return false;
    this.slots.delete(key);
    const now = this.context?.currentTime || 0;
    try {
      slot.gain.gain.cancelScheduledValues?.(now);
      slot.gain.gain.setValueAtTime(NEAR_ZERO_GAIN, now);
    } catch { /* ignore */ }
    for (const node of [slot.source, slot.keeper?.source]) {
      try { node?.stop?.(0); } catch { /* not started / already stopped */ }
      try { node?.disconnect?.(); } catch { /* ignore */ }
    }
    try { slot.gain.disconnect?.(); } catch { /* ignore */ }
    try { slot.keeper?.gain?.disconnect?.(); } catch { /* ignore */ }
    slot.audible = false;
    return true;
  }

  stopAll() {
    for (const key of [...this.slots.keys(), ...this.pending.keys()]) {
      this.stop(key);
    }
  }
}
