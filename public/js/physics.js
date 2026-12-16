import { HALF, CURB } from './track.js';

/**
 * Arcade car dynamics on the XZ plane.
 * Heading theta: forward = (sin t, cos t), right = (-cos t, sin t).
 * Steering input > 0 means "turn right", which decreases theta.
 */

export function makeCarState() {
  return { x: 0, z: 0, theta: 0, vx: 0, vz: 0, steer: 0, yaw: 0, vf: 0, vr: 0, hint: -1, loc: null, braking: false };
}

export const NEUTRAL_INPUT = Object.freeze({ steer: 0, throttle: 0, brake: 0, handbrake: false });

export function stepCar(st, spec, inp, dt, track) {
  const vmax = spec.top / 3.6;
  const fx = Math.sin(st.theta), fz = Math.cos(st.theta);
  const rx = -fz, rz = fx;

  let vf = st.vx * fx + st.vz * fz;
  let vr = st.vx * rx + st.vz * rz;

  st.steer += (inp.steer - st.steer) * (1 - Math.exp(-9 * dt));

  const thr = inp.throttle, brk = inp.brake;
  let acc = 0;
  if (thr > 0) {
    if (vf < -0.5) acc += spec.accel * 2.2 * thr;
    else acc += spec.accel * thr * Math.max(0, 1 - Math.max(0, vf) / vmax);
  }
  if (brk > 0) {
    if (vf > 0) acc -= spec.accel * 1.7 * brk;
  }

  vf += acc * dt;
  // Brakes cannot be used as reverse gear: clamp any braking overshoot at rest.
  if (brk > 0) vf = Math.max(0, vf);
  if (thr === 0 && brk === 0) {
    const f = Math.min(Math.abs(vf), 3 * dt);
    vf -= Math.sign(vf) * f;
  }
  vf -= vf * 0.04 * dt;

  const hb = !!inp.handbrake;
  const grip = hb ? spec.grip * 0.2 : spec.grip;
  vr *= Math.exp(-grip * dt);
  if (hb) vf *= Math.exp(-0.35 * dt);

  const speedFactor = Math.min(1, Math.abs(vf) / 5) * (vf < 0 ? -1 : 1);
  const rate = spec.steer / (1 + Math.abs(vf) * 0.04);
  st.yaw = -st.steer * rate * speedFactor * (hb ? 1.3 : 1);
  st.theta += st.yaw * dt;

  st.vx = fx * vf + rx * vr;
  st.vz = fz * vf + rz * vr;
  st.x += st.vx * dt;
  st.z += st.vz * dt;

  // Barriers
  const loc = track.locate(st.x, st.z, st.hint);
  st.hint = loc.idx;
  st.loc = loc;
  const limit = HALF + CURB - 0.9;
  let impact = 0;
  if (Math.abs(loc.d) > limit) {
    const sgn = Math.sign(loc.d);
    const nx = loc.rx * sgn, nz = loc.rz * sgn;
    const excess = Math.abs(loc.d) - limit;
    st.x -= nx * excess;
    st.z -= nz * excess;
    const vn = st.vx * nx + st.vz * nz;
    if (vn > 0) {
      st.vx -= nx * vn * 1.25;
      st.vz -= nz * vn * 1.25;
      st.vx *= 0.94;
      st.vz *= 0.94;
      impact = vn;
    }
  }

  st.vf = vf;
  st.vr = vr;
  st.braking = brk > 0 && vf > 0.5;
  return impact;
}

/** Push the local car `a` away from remote car `b` (b is not affected). Returns impact speed. */
export function collide(a, aSpec, b, bSpec) {
  const dx = a.x - b.x, dz = a.z - b.z;
  const d = Math.hypot(dx, dz);
  const min = 2.7;
  if (d >= min || d < 0.001) return 0;
  const nx = dx / d, nz = dz / d;
  const pen = min - d;
  a.x += nx * pen;
  a.z += nz * pen;
  const rel = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  if (rel < 0) {
    const m = bSpec.mass / (aSpec.mass + bSpec.mass);
    const j = -rel * 1.25 * 2 * m;
    a.vx += nx * j;
    a.vz += nz * j;
    return -rel;
  }
  return 0;
}

export function lerpAngle(a, b, t) {
  const d = ((((b - a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return a + d * t;
}
