const STYLES = [
  { name: 'Nova', personality: 'Defensive', difficulty: 'easy', pace: 0.94, laneBias: 1.0, passing: 0.34, defense: 0.92, risk: 0.18, reaction: 3.8, lineError: 0.48 },
  { name: 'Rex', personality: 'Strategic', difficulty: 'medium', pace: 0.98, laneBias: -0.7, passing: 0.70, defense: 0.58, risk: 0.48, reaction: 5.4, lineError: 0.22 },
  { name: 'Mika', personality: 'Technical', difficulty: 'medium', pace: 0.97, laneBias: 0.1, passing: 0.52, defense: 0.46, risk: 0.34, reaction: 6.1, lineError: 0.12 },
  { name: 'Bolt', personality: 'Aggressive', difficulty: 'hard', pace: 1.0, laneBias: -0.35, passing: 0.94, defense: 0.80, risk: 0.82, reaction: 7.2, lineError: 0.16 },
  { name: 'Kite', personality: 'Balanced', difficulty: 'professional', pace: 1.0, laneBias: 0.45, passing: 0.78, defense: 0.68, risk: 0.58, reaction: 8.0, lineError: 0.04 },
];

const DIFFICULTIES = {
  easy: { pace: 0.91, skill: 0.70, braking: 0.66, response: 0.72 },
  medium: { pace: 0.96, skill: 0.84, braking: 0.79, response: 0.90 },
  hard: { pace: 0.99, skill: 0.93, braking: 0.88, response: 1.02 },
  professional: { pace: 1.0, skill: 0.99, braking: 0.96, response: 1.08 },
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrapAngle = (value) => Math.atan2(Math.sin(value), Math.cos(value));
const trackModels = new WeakMap();
const HALF_ROAD = 9;
const ROAD_CLEARANCE = 1.65;
const MAX_LANE = HALF_ROAD - ROAD_CLEARANCE;
const LANE_SPACING = 3.8;

export function aiProfile(slot, difficulty) {
  const style = STYLES[((Math.trunc(slot) % STYLES.length) + STYLES.length) % STYLES.length];
  const tierName = difficulty && DIFFICULTIES[difficulty] ? difficulty : style.difficulty;
  const tier = DIFFICULTIES[tierName];
  return Object.freeze({
    ...style,
    difficulty: tierName,
    pace: style.pace * tier.pace,
    skill: tier.skill,
    brakingSkill: tier.braking,
    response: tier.response,
  });
}

/** Precompute geometry once per track for inexpensive AI calls on both client and server. */
export function getAITrackModel(track) {
  let model = trackModels.get(track);
  if (model) return model;

  const curvature = new Float32Array(track.N);
  const racingLine = new Float32Array(track.N);
  for (let i = 0; i < track.N; i++) {
    const previous = (i - 1 + track.N) % track.N;
    const next = (i + 1) % track.N;
    const headingBefore = Math.atan2(track.T[previous].x, track.T[previous].z);
    const headingAfter = Math.atan2(track.T[next].x, track.T[next].z);
    let delta = wrapAngle(headingAfter - headingBefore);
    const distance = track.len[previous] + track.len[i];
    curvature[i] = distance > 0 ? delta / distance : 0;
  }

  // A modest, smoothed move toward the inside of each bend creates an apex line
  // without asking a car to make abrupt or unsafe edge-to-edge transitions.
  for (let i = 0; i < track.N; i++) {
    let weighted = 0, total = 0;
    for (let offset = -4; offset <= 4; offset++) {
      const j = (i + offset + track.N) % track.N;
      const weight = 5 - Math.abs(offset);
      weighted += curvature[j] * weight;
      total += weight;
    }
    racingLine[i] = clamp(-(weighted / total) * 105, -2.0, 2.0);
  }

  model = Object.freeze({ curvature, racingLine });
  trackModels.set(track, model);
  return model;
}

function signedTrackDistance(fromS, toS, length) {
  let distance = toS - fromS;
  if (distance > length / 2) distance -= length;
  else if (distance < -length / 2) distance += length;
  return distance;
}

function laneCandidates(baseLane, currentLane) {
  const candidates = [baseLane, baseLane - LANE_SPACING, baseLane + LANE_SPACING, currentLane]
    .map((lane) => clamp(lane, -MAX_LANE, MAX_LANE));
  return candidates.filter((lane, index) => candidates.findIndex((other) => Math.abs(other - lane) < 0.25) === index);
}

function laneRisk(lane, racer, nearby, speed, profile, track) {
  let score = 0;
  let blocker = null;
  let threat = null;
  const horizon = clamp(0.72 + profile.reaction * 0.055, 0.8, 1.25);
  const ownLoc = racer.st.loc;
  const ownLateralSpeed = racer.st.vx * ownLoc.rx + racer.st.vz * ownLoc.rz;
  for (const other of nearby) {
    if (!other || other.id === racer.id || other.finished || !other.st?.loc) continue;
    const ds = signedTrackDistance(racer.st.loc.s, other.st.loc.s, track.L);
    const lateralGap = Math.abs(other.st.loc.d - lane);
    const otherSpeed = Number.isFinite(other.st.vf) ? other.st.vf : Math.hypot(other.st.vx || 0, other.st.vz || 0);
    const closing = speed - otherSpeed;
    const predictedDs = ds - closing * horizon;
    const otherLateralSpeed = other.st.vx * other.st.loc.rx + other.st.vz * other.st.loc.rz;
    let closestPredictedDistance = Infinity;
    for (const time of [0, horizon * 0.5, horizon]) {
      const ownBlend = Math.min(1, time / 0.9);
      const ownD = racer.st.loc.d + (lane - racer.st.loc.d) * ownBlend + ownLateralSpeed * Math.min(time, 0.4);
      const otherD = other.st.loc.d + otherLateralSpeed * Math.min(time, 0.4);
      const longitudinal = ds - closing * time;
      closestPredictedDistance = Math.min(closestPredictedDistance, Math.hypot(longitudinal, otherD - ownD));
    }

    // A predicted near-side or longitudinal overlap is unsafe, even for an
    // aggressive personality. Include the turn-in interval and the actual XZ
    // motion so a lane change does not treat the destination as instantly reached.
    if (Math.abs(predictedDs) < 7.0 && lateralGap < 3.7) {
      score += (7.0 - Math.abs(predictedDs)) * (3.0 + (1 - profile.risk) * 1.5);
    }
    if (closestPredictedDistance < 4.5) {
      score += (4.5 - closestPredictedDistance) * (4.2 + (1 - profile.risk) * 1.4);
      if (!threat || closestPredictedDistance < threat.distance) {
        threat = { ...other, distance: closestPredictedDistance, ds, speed: otherSpeed };
      }
    }

    if (ds > 0 && ds < 64 && lateralGap < 3.1) {
      const timeToCatch = ds / Math.max(0.8, closing);
      const otherProgress = Number.isFinite(other.prog) ? other.prog : 0;
      const racerProgress = Number.isFinite(racer.prog) ? racer.prog : 0;
      const slower = otherSpeed < speed - 1.5 || otherProgress > racerProgress;
      if (slower) {
        const pressure = clamp((4.6 - timeToCatch) / 4.6, 0, 1);
        score += pressure * (4.5 + profile.passing * 7.0);
        if (!blocker || ds < signedTrackDistance(racer.st.loc.s, blocker.st.loc.s, track.L)) blocker = other;
      }
    }

    // Avoid moving across the nose of a car which is closing from behind.
    if (ds < 0 && ds > -22 && lateralGap < 3.3) {
      const closingFromBehind = otherSpeed - speed;
      if (closingFromBehind > 0.5) {
        const timeToReach = -ds / closingFromBehind;
        if (timeToReach < 2.5) score += (2.5 - timeToReach) * (4 + profile.defense * 2);
      }
    }
  }
  return { score, blocker, threat };
}

function chooseLane(racer, nearby, track, profile, baseLane, speed, state, dt) {
  state.laneHold = Math.max(0, state.laneHold - dt);
  const candidates = laneCandidates(baseLane, state.lane);
  let bestLane = state.lane;
  let bestScore = Infinity;
  let currentScore = Infinity;

  for (const lane of candidates) {
    const risk = laneRisk(lane, racer, nearby, speed, profile, track);
    const stabilityCost = Math.abs(lane - state.lane) * (0.62 + profile.defense * 0.24);
    const lineCost = Math.abs(lane - baseLane) * (0.32 + profile.passing * 0.18);
    const score = risk.score + stabilityCost + lineCost;
    if (Math.abs(lane - state.lane) < 0.25) currentScore = score;
    if (score < bestScore) {
      bestScore = score;
      bestLane = lane;
    }
  }

  const currentRisk = laneRisk(state.lane, racer, nearby, speed, profile, track);
  const unsafe = currentRisk.score > 16;
  const worthwhile = currentScore - bestScore > (profile.personality === 'Aggressive' ? 1.0 : 2.0);
  if (state.laneHold <= 0 || unsafe) {
    if (Math.abs(bestLane - state.lane) > 1 && (worthwhile || unsafe)) {
      state.lane = bestLane;
      state.laneHold = 0.9 + profile.passing * 0.55;
    } else if (!unsafe && Math.abs(state.lane - baseLane) > 0.35) {
      state.lane = baseLane;
      state.laneHold = 0.65;
    }
  }

  state.passTargetId = currentRisk.blocker?.id || null;
  state.threatId = currentRisk.threat?.id || null;
  state.mode = state.recovering
    ? 'recover'
    : currentRisk.threat
      ? 'avoid'
      : state.passTargetId && Math.abs(state.lane - baseLane) > 1.2
        ? 'overtake'
        : 'race';
  return state.lane;
}

function targetIndexAtDistance(track, loc, distance) {
  let index = loc.idx;
  const wanted = Math.min(distance, track.L - 1);
  for (let step = 1; step <= track.N; step++) {
    index = (loc.idx + step) % track.N;
    let ahead = track.cum[index] - loc.s;
    if (ahead < 0) ahead += track.L;
    if (ahead >= wanted) return index;
  }
  return index;
}

function cornerTargetSpeed(track, racer, profile, model, loc) {
  const spec = racer.spec;
  const topSpeed = spec.top / 3.6;
  const lateralAcceleration = Math.max(2.8, spec.grip * (0.56 + profile.skill * 0.38));
  const brakingAcceleration = Math.max(2.5, spec.accel * 1.7 * profile.brakingSkill * 0.78);
  let target = topSpeed * profile.pace;

  // Sample upcoming curvature along the actual track and apply a braking-distance
  // envelope so the AI starts slowing before the corner, not at its apex.
  for (let step = 0; step <= 72; step += 2) {
    const index = (loc.idx + step) % track.N;
    const curvature = Math.abs(model.curvature[index]);
    if (curvature < 0.0008) continue;
    let distance = step === 0 ? 0 : track.cum[index] - loc.s;
    if (distance < 0) distance += track.L;
    const cornerSpeed = Math.min(topSpeed, Math.sqrt(lateralAcceleration / curvature));
    const approachSpeed = Math.sqrt(cornerSpeed * cornerSpeed + 2 * brakingAcceleration * distance);
    target = Math.min(target, approachSpeed);
  }
  return Math.max(4, target);
}

function makeState(racer, loc) {
  return {
    lane: clamp(loc.d, -MAX_LANE, MAX_LANE),
    laneHold: 0,
    mode: 'race',
    passTargetId: null,
    threatId: null,
    recovering: false,
    recoveryClearTime: 0,
    stuckTime: 0,
    lastProgress: Number.isFinite(racer.prog) ? racer.prog : 0,
  };
}

export function aiInput(racer, nearby, track, dt) {
  const profile = racer.aiProfile || aiProfile(Math.max(0, (racer.slot || 1) - 1));
  const model = getAITrackModel(track);
  const st = racer.st;
  const loc = st.loc || track.locate(st.x, st.z, st.hint);
  st.loc = loc;
  st.hint = loc.idx;
  const state = racer.aiState || (racer.aiState = makeState(racer, loc));
  const speed = Math.max(0, Number.isFinite(st.vf) ? st.vf : 0);
  const progress = Number.isFinite(racer.prog) ? racer.prog : state.lastProgress;

  if (speed < 1.0 && Math.abs(progress - state.lastProgress) < 0.02) state.stuckTime += dt;
  else state.stuckTime = 0;
  state.lastProgress = progress;

  const localCurvature = model.curvature[loc.idx];
  const racingLine = model.racingLine[loc.idx];
  const baseLane = clamp(racingLine + profile.laneBias, -MAX_LANE, MAX_LANE);
  const tangent = track.T[loc.idx];
  const trackHeading = Math.atan2(tangent.x, tangent.z);
  const headingErrorToTrack = wrapAngle(trackHeading - st.theta);
  const badHeading = Math.abs(headingErrorToTrack) > 1.25;
  if (!state.recovering && (Math.abs(loc.d) > 6.2 || (badHeading && speed > 5) || state.stuckTime > 1.6)) {
    state.recovering = true;
    state.recoveryClearTime = 0;
  }
  if (state.recovering) {
    if (Math.abs(loc.d) < 4.2 && Math.abs(headingErrorToTrack) < 0.55 && speed > 2) state.recoveryClearTime += dt;
    else state.recoveryClearTime = 0;
    if (state.recoveryClearTime > 0.55) {
      state.recovering = false;
      state.recoveryClearTime = 0;
      state.stuckTime = 0;
    }
  }

  const selectedLane = state.recovering
    ? (state.lane += (0 - state.lane) * (1 - Math.exp(-profile.response * dt)))
    : chooseLane(racer, nearby, track, profile, baseLane, speed, state, dt);
  const finalLaneRisk = laneRisk(selectedLane, racer, nearby, speed, profile, track);
  state.trafficThreat = finalLaneRisk.threat;
  const lookAhead = clamp(10 + speed * (0.34 + profile.skill * 0.18), 12, 34);
  const targetIndex = targetIndexAtDistance(track, loc, lookAhead);
  const targetCenter = track.C[targetIndex];
  const targetRight = track.R[targetIndex];
  const laneAtTarget = state.recovering
    ? 0
    : clamp(selectedLane + model.racingLine[targetIndex] - racingLine, -MAX_LANE, MAX_LANE);
  const targetX = targetCenter.x + targetRight.x * laneAtTarget;
  const targetZ = targetCenter.z + targetRight.z * laneAtTarget;
  const desiredHeading = Math.atan2(targetX - st.x, targetZ - st.z);
  const headingError = wrapAngle(desiredHeading - st.theta);
  const desiredCurvature = (2 * Math.sin(headingError)) / lookAhead;
  const steeringRate = racer.spec.steer / (1 + speed * 0.04);
  const speedFactor = Math.min(1, speed / 5);
  const yawPerSteer = steeringRate * speedFactor;
  const steerTarget = speed > 0.25
    ? clamp(-(speed * desiredCurvature) / Math.max(0.08, yawPerSteer), -1, 1)
    : clamp(-headingError * 0.55, -0.5, 0.5);
  // stepCar already low-pass filters the steering input; a second filter here
  // adds enough lag to miss this track's tightest turn-in points.
  const steer = steerTarget;

  let wantedSpeed = cornerTargetSpeed(track, racer, profile, model, loc);
  if (state.trafficThreat?.ds > -1 && state.trafficThreat.distance < 4.5) {
    wantedSpeed = Math.min(wantedSpeed, Math.max(0, state.trafficThreat.speed - 1.0));
  }
  if (state.recovering) wantedSpeed = Math.min(wantedSpeed, Math.max(5, speed * 0.62));
  const speedError = wantedSpeed - speed;
  let throttle = 0;
  let brake = 0;
  if (speedError < -0.65) {
    brake = clamp((-speedError) / Math.max(2.5, racer.spec.accel * 1.7 * profile.brakingSkill), 0.18, 1);
  } else {
    throttle = clamp(0.24 + speedError / (4.8 + profile.skill * 1.5), 0.18, 1);
  }

  // Easy drivers make deterministic, low-frequency line/speed imperfections;
  // higher tiers are smoother and more consistent. The signal is track-position
  // based, so server and solo simulations make the same decision at the same state.
  const progressBand = Math.floor((Number.isFinite(racer.prog) ? racer.prog : loc.s) / 36);
  const variation = Math.sin((racer.slot + 1) * 7.13 + progressBand * 0.83) * profile.lineError;
  const lineError = state.recovering ? 0 : variation;
  const finalLane = clamp(laneAtTarget + lineError, -MAX_LANE, MAX_LANE);
  const safeSteer = clamp(steer - (finalLane - laneAtTarget) * 0.035, -1, 1);

  state.curvature = localCurvature;
  state.wantedSpeed = wantedSpeed;
  state.line = finalLane;
  if (state.recovering) state.mode = 'recover';

  return {
    steer: safeSteer,
    throttle,
    brake,
    // Drift is a rare, controlled correction for the aggressive style only; the
    // speed planner normally keeps all drivers within grip-aware corner speeds.
    handbrake: !state.recovering && profile.personality === 'Aggressive' && speed > wantedSpeed * 1.2 && Math.abs(localCurvature) > 0.012 && Math.abs(loc.d) < 4,
  };
}
