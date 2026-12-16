/** Tiny WebAudio engine sound + beeps. Starts after the first user gesture. */
export const Sound = {
  ctx: null,
  osc: null,
  osc2: null,
  gain: null,
  muted: false,

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 0;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    this.osc = this.ctx.createOscillator();
    this.osc.type = 'sawtooth';
    this.osc2 = this.ctx.createOscillator();
    this.osc2.type = 'square';
    this.osc.connect(filter);
    this.osc2.connect(filter);
    filter.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    this.osc.start();
    this.osc2.start();
  },

  setMuted(m) {
    this.muted = m;
    if (this.gain && m) this.gain.gain.value = 0;
  },

  engine(speedRatio, throttle, active) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const gear = (speedRatio * 5) % 1;                 // fake gearbox for a rising/falling note
    const f = 55 + (speedRatio * 5 > 0 ? gear * 95 : 0) + speedRatio * 60 + throttle * 18;
    this.osc.frequency.setTargetAtTime(f, t, 0.05);
    this.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.05);
    const target = active ? 0.035 + throttle * 0.03 : 0;
    this.gain.gain.setTargetAtTime(target, t, 0.08);
  },

  beep(freq = 660, dur = 0.18, vol = 0.12) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'square';
    o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.ctx.destination);
    o.start(t); o.stop(t + dur);
  },

  thud() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.2);
    g.gain.setValueAtTime(0.25, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    o.connect(g); g.connect(this.ctx.destination);
    o.start(t); o.stop(t + 0.26);
  },
};
