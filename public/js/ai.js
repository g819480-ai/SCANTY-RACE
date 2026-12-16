const AI_PROFILES = [
  { name: 'Nova', difficulty: 'easy', pace: 0.82, lookAhead: 18, aggression: 0.22, line: -0.28, reaction: 4.5 },
  { name: 'Rex', difficulty: 'medium', pace: 0.93, lookAhead: 24, aggression: 0.48, line: 0.18, reaction: 6.5 },
  { name: 'Mika', difficulty: 'medium', pace: 0.96, lookAhead: 27, aggression: 0.58, line: -0.12, reaction: 7.0 },
  { name: 'Bolt', difficulty: 'hard', pace: 1.02, lookAhead: 32, aggression: 0.72, line: 0.24, reaction: 8.5 },
  { name: 'Kite', difficulty: 'hard', pace: 1.05, lookAhead: 36, aggression: 0.82, line: -0.18, reaction: 9.5 },
];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrapAngle = (value) => Math.atan2(Math.sin(value), Math.cos(value));

export function aiProfile(slot) {
  return AI_PROFILES[Math.max(0, slot) % AI_PROFILES.length];
}

function targetPoint(track, racer, profile, nearby) {
  const loc = racer.st.loc || track.locate(racer.st.x, racer.st.z, racer.st.hint);
  const current = loc.idx;
  const step = Math.max(8, Math.round(profile.lookAhead * 0.6));
  const targetIndex = (current + step) % track.N;
  const tangent = track.T[targetIndex];
  let lateral = profile.line;

  for (const other of nearby) {
    if (other === racer || !other.st.loc) continue;
    let ds = other.st.loc.s - loc.s;
    if (ds < -track.L / 2) ds += track.L;
    if (ds > track.L / 2) ds -= track.L;
    if (Math.abs(ds) < 18 && Math.abs(other.st.loc.d - lateral) < 3) {
      lateral += other.st.loc.d <= lateral ? 1.4 : -1.4;
    }
  }

  const center = track.C[targetIndex];
  const right = track.R[targetIndex];
  return {
    x: center.x + right.x * clamp(lateral, -5.2, 5.2),
    z: center.z + right.z * clamp(lateral, -5.2, 5.2),
    tangent,
  };
}

function targetSpeed(track, racer, profile) {
  const loc = racer.st.loc || track.locate(racer.st.x, racer.st.z, racer.st.hint);
  const a = track.T[loc.idx];
  const b = track.T[(loc.idx + 14) % track.N];
  const bend = Math.abs(wrapAngle(Math.atan2(b.x, b.z) - Math.atan2(a.x, a.z)));
  const cornerFactor = clamp(1 - bend * 1.8, 0.38, 1);
  return (racer.spec.top / 3.6) * profile.pace * cornerFactor;
}

export function aiInput(racer, nearby, track, dt) {
  const profile = racer.aiProfile || aiProfile(racer.slot);
  const st = racer.st;
  const loc = st.loc || track.locate(st.x, st.z, st.hint);
  const target = targetPoint(track, racer, profile, nearby);
  const desired = Math.atan2(target.x - st.x, target.z - st.z);
  const headingError = wrapAngle(desired - st.theta);
  // Physics defines positive steering as a decrease in heading, so negate the
  // target-heading error to turn toward the waypoint rather than away from it.
  const steerTarget = clamp(-headingError * (1.8 + profile.aggression), -1, 1);
  const steer = st.steer + (steerTarget - st.steer) * (1 - Math.exp(-profile.reaction * dt));
  const speed = Math.max(0, st.vf);
  const wanted = targetSpeed(track, racer, profile);
  const brake = speed > wanted * 1.08 ? clamp((speed - wanted) / Math.max(1, wanted), 0, 1) : 0;
  const throttle = brake > 0.2 ? 0 : clamp((wanted - speed) / 10 + 0.45, 0.25, 1);

  // Recover from a large excursion without teleporting or following the human.
  const recovery = Math.abs(loc.d) > 7;
  return {
    steer: recovery ? clamp(-loc.d * 0.12, -0.65, 0.65) : steer,
    throttle: recovery ? 0.8 : throttle,
    brake: recovery ? 0 : brake,
    handbrake: !recovery && Math.abs(headingError) > 1.0 && speed > 14,
  };
}
