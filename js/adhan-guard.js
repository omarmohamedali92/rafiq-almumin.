// Single-adhan invariant + user-stop guard.
//
// The adhan can be produced by several routes (pre-armed WebAudio
// prayer slot, pre-armed ordinary-alarm slot with tone='adhan', the
// adhanAudio element, the keep-alive element, the tone-player
// fallback). Omar opened the app to TWO adhans sounding together
// that would not stop, so every route must claim this lock before
// sounding, and a user stop must poison that prayer's key so no
// interval / catch-up / gesture handler can restart it. Explicit
// user actions (preview/test, «تشغيل الصوت الآن») may bypass the
// stopped-key guard, never the single-active lock.

export class AdhanGuard {
  constructor() {
    this.active = null; // { id, source, key }
    this.stoppedKeys = new Set();
    this.generation = 0;
  }

  // Claim the one adhan slot. Returns a token, or null when another
  // adhan is already active or this key was stopped by the user.
  begin(source, key = null, { explicit = false } = {}) {
    if (this.active) return null;
    if (key && this.stoppedKeys.has(key) && !explicit) return null;
    if (key && explicit) this.stoppedKeys.delete(key);
    const token = { id: ++this.generation, source, key };
    this.active = token;
    return token;
  }

  isCurrent(token) {
    return Boolean(token && this.active === token);
  }

  get isActive() {
    return Boolean(this.active);
  }

  isStopped(key) {
    return Boolean(key && this.stoppedKeys.has(key));
  }

  // User stop: release the lock, invalidate every outstanding token,
  // and remember the key so the same prayer/alarm cannot restart.
  stop(key = null) {
    this.generation += 1;
    if (this.active?.key) this.stoppedKeys.add(this.active.key);
    if (key) this.stoppedKeys.add(key);
    this.active = null;
  }

  // Natural end (adhan finished): release without poisoning the key.
  end(token = null) {
    if (!token || this.active === token) this.active = null;
  }
}

// A tap must never start/resume adhan sound when it lands on a sheet
// (above all the stop sheet itself: pointerdown fires before the
// stop button's click, and resuming a frozen context there is what
// made a scheduled adhan audible right as Omar tapped stop), nor
// while an adhan is already audible.
export function shouldUnlockAudioFromGesture({ inSheet = false, adhanActive = false } = {}) {
  return !inSheet && !adhanActive;
}
