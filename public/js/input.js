/** Keyboard, on-screen touch buttons and optional tilt steering. */
const keys = new Set();
const touch = { left: false, right: false, gas: false, brake: false, drift: false };

export const Input = {
  settings: { tilt: false, invert: false, autogas: false },
  tilt: 0,
  neutral: null,
  lastBeta: 0,

  init() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('blur', () => keys.clear());

    // Touch buttons: <button data-hold="left|right|gas|brake|drift">
    document.querySelectorAll('[data-hold]').forEach((el) => {
      const name = el.dataset.hold;
      const set = (v) => { touch[name] = v; el.classList.toggle('down', v); };
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); set(true); });
      el.addEventListener('pointerup', () => set(false));
      el.addEventListener('pointercancel', () => set(false));
      el.addEventListener('lostpointercapture', () => set(false));
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    });

    window.addEventListener('deviceorientation', (e) => {
      if (e.beta == null) return;
      const angle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
      // Steering-wheel tilt in landscape is reported on beta; portrait on gamma.
      let raw = (angle === 90 || angle === 270 || angle === -90) ? e.beta : e.gamma;
      let sign = (angle === 270 || angle === -90) ? -1 : 1;
      this.lastBeta = raw * sign;
      if (this.neutral == null) this.neutral = this.lastBeta;
      this.tilt = Math.max(-1, Math.min(1, (this.lastBeta - this.neutral) / 28));
    });
  },

  calibrate() { this.neutral = this.lastBeta; },

  async enableTilt() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        return res === 'granted';
      }
      return true;
    } catch { return false; }
  },

  get() {
    let steer = 0;
    if (keys.has('ArrowRight') || keys.has('KeyD') || touch.right) steer += 1;
    if (keys.has('ArrowLeft') || keys.has('KeyA') || touch.left) steer -= 1;
    if (this.settings.tilt) {
      const t = this.tilt * (this.settings.invert ? -1 : 1);
      if (Math.abs(t) > 0.06) steer = t;
    }
    const gas = keys.has('ArrowUp') || keys.has('KeyW') || touch.gas || this.settings.autogas;
    const brake = keys.has('ArrowDown') || keys.has('KeyS') || touch.brake;
    const drift = keys.has('Space') || touch.drift;
    return { steer, throttle: gas && !brake ? 1 : 0, brake: brake ? 1 : 0, handbrake: drift };
  },
};
