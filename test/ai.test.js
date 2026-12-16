import test from 'node:test';
import assert from 'node:assert/strict';
import { CARS } from '../public/js/cars.js';
import { aiInput, aiProfile, getAITrackModel } from '../public/js/ai.js';
import { collide, makeCarState, stepCar } from '../public/js/physics.js';
import { createTrackData } from '../public/js/track.js';

const track = createTrackData();
const STEP = 1 / 120;

function racerAtIndex(id, index, slot, { lane = 0, speed = 0, difficulty = 'professional', car = 4 } = {}) {
  const st = makeCarState();
  st.x = track.C[index].x + track.R[index].x * lane;
  st.z = track.C[index].z + track.R[index].z * lane;
  st.theta = Math.atan2(track.T[index].x, track.T[index].z);
  st.vf = speed;
  st.vx = Math.sin(st.theta) * speed;
  st.vz = Math.cos(st.theta) * speed;
  st.loc = track.locate(st.x, st.z, -1);
  st.hint = st.loc.idx;
  return {
    id, slot, st, spec: CARS[car], prog: st.loc.s, finished: false,
    aiProfile: aiProfile(slot, difficulty),
  };
}

function snapshotOf(racers) {
  return racers.map((racer) => ({
    id: racer.id, slot: racer.slot, prog: racer.prog, finished: racer.finished,
    st: { ...racer.st, loc: racer.st.loc },
  }));
}

function progressDelta(from, to) {
  let delta = to - from;
  if (delta < -track.L / 2) delta += track.L;
  else if (delta > track.L / 2) delta -= track.L;
  return delta;
}

test('AI braking envelope slows before the sharpest upcoming corner', () => {
  const model = getAITrackModel(track);
  let apex = 0;
  for (let i = 1; i < track.N; i++) {
    if (Math.abs(model.curvature[i]) > Math.abs(model.curvature[apex])) apex = i;
  }
  const approach = (apex - 8 + track.N) % track.N;
  const racer = racerAtIndex('corner-ai', approach, 1, { speed: 30 });
  const input = aiInput(racer, [], track, STEP);

  assert.ok(Math.abs(model.curvature[apex]) > 0.01, 'test track should contain a meaningful corner');
  assert.ok(racer.aiState.wantedSpeed < racer.st.vf - 2, 'corner planner should lower the target before turn-in');
  assert.ok(input.brake > 0, 'AI should apply braking before the apex');
});

test('difficulty tiers change attainable pace and handling behavior', () => {
  const personalities = Array.from({ length: 5 }, (_, slot) => aiProfile(slot));
  assert.equal(new Set(personalities.map((profile) => profile.personality)).size, 5);
  assert.equal(new Set(personalities.map((profile) => profile.laneBias)).size, 5);

  const tiers = ['easy', 'medium', 'hard', 'professional'];
  const profiles = tiers.map((difficulty) => aiProfile(2, difficulty));
  for (let i = 1; i < profiles.length; i++) {
    assert.ok(profiles[i].pace > profiles[i - 1].pace);
    assert.ok(profiles[i].skill > profiles[i - 1].skill);
    assert.ok(profiles[i].brakingSkill > profiles[i - 1].brakingSkill);
  }

  const targetSpeeds = tiers.map((difficulty) => {
    const racer = racerAtIndex('tier-ai', 100, 2, { difficulty });
    aiInput(racer, [], track, STEP);
    return racer.aiState.wantedSpeed;
  });
  assert.ok(targetSpeeds[0] < targetSpeeds[1]);
  assert.ok(targetSpeeds[1] < targetSpeeds[2]);
  assert.ok(targetSpeeds[2] < targetSpeeds[3]);
});

test('AI selects an overtaking line for a slower car ahead and defends against a fast car behind', () => {
  const attacker = racerAtIndex('attacker', 100, 2, { speed: 18 });
  const blocker = racerAtIndex('blocker', 106, 3, { speed: 10 });
  const passInput = aiInput(attacker, [blocker], track, STEP);
  assert.equal(attacker.aiState.mode, 'overtake');
  assert.equal(attacker.aiState.passTargetId, blocker.id);
  assert.ok(Math.abs(attacker.aiState.lane) > 2.5, 'attacker should commit to a passing lane');
  assert.equal(passInput.brake, 0, 'a safe passing lane should not brake as if a collision were unavoidable');

  const defender = racerAtIndex('defender', 100, 2, { speed: 20 });
  const challenger = racerAtIndex('challenger', 95, 3, { speed: 30 });
  aiInput(defender, [challenger], track, STEP);
  assert.equal(defender.aiState.mode, 'avoid');
  assert.equal(defender.aiState.threatId, challenger.id);
  assert.ok(Math.abs(defender.aiState.lane) > 2.5, 'defender should move away from the predicted rear-car overlap');
});

test('AI maintains a safe gap during a fixed-step wheel-to-wheel pass', () => {
  const attacker = racerAtIndex('attacker', 100, 2, { speed: 18 });
  const blocker = racerAtIndex('blocker', 106, 3, { speed: 10 });
  let minimumSeparation = Infinity;
  let chosePass = false;

  for (let tick = 0; tick < 5 / STEP; tick++) {
    const snapshot = snapshotOf([attacker, blocker]);
    const attackerInput = aiInput(attacker, [snapshot[1]], track, STEP);
    const blockerInput = aiInput(blocker, [snapshot[0]], track, STEP);
    chosePass ||= attacker.aiState.mode === 'overtake';
    stepCar(attacker.st, attacker.spec, attackerInput, STEP, track);
    stepCar(blocker.st, blocker.spec, blockerInput, STEP, track);
    attacker.prog += progressDelta(attacker.prog, attacker.st.loc.s);
    blocker.prog += progressDelta(blocker.prog, blocker.st.loc.s);
    minimumSeparation = Math.min(minimumSeparation, Math.hypot(
      attacker.st.x - blocker.st.x,
      attacker.st.z - blocker.st.z,
    ));
  }

  assert.ok(chosePass, 'AI should enter an overtake state before completing the pass');
  assert.ok(minimumSeparation > 2.7, `AI cars came within collision range: ${minimumSeparation} m`);
});

test('AI recovers from an off-track start without teleporting', () => {
  const racer = racerAtIndex('recovery-ai', 200, 1);
  racer.st.x += track.R[200].x * 10;
  racer.st.z += track.R[200].z * 10;
  racer.st.loc = track.locate(racer.st.x, racer.st.z, -1);
  racer.st.hint = racer.st.loc.idx;
  let maxStepDistance = 0;

  for (let tick = 0; tick < 8 / STEP; tick++) {
    const before = [racer.st.x, racer.st.z];
    const input = aiInput(racer, [], track, STEP);
    stepCar(racer.st, racer.spec, input, STEP, track);
    maxStepDistance = Math.max(maxStepDistance, Math.hypot(racer.st.x - before[0], racer.st.z - before[1]));
  }

  assert.ok(Math.abs(racer.st.loc.d) < 6.2, `AI did not return to the road: lateral offset ${racer.st.loc.d}`);
  assert.ok(racer.st.vf > 2, 'recovered AI should resume forward movement');
  assert.ok(maxStepDistance < 1.0, 'recovery must use ordinary fixed-step movement (allowing the initial barrier clamp)');
});

test('frozen shared snapshots make AI decisions independent of iteration order', () => {
  const first = Array.from({ length: 4 }, (_, i) => racerAtIndex(`ai-${i}`, 100 + i * 4, i, { speed: 12 + i * 2 }));
  const second = Array.from({ length: 4 }, (_, i) => racerAtIndex(`ai-${i}`, 100 + i * 4, i, { speed: 12 + i * 2 }));
  const firstSnapshot = snapshotOf(first);
  const secondSnapshot = snapshotOf(second);
  const outputsA = new Map(first.map((racer) => [racer.id, aiInput(racer, firstSnapshot, track, STEP)]));
  const outputsB = new Map([...second].reverse().map((racer) => [racer.id, aiInput(racer, secondSnapshot, track, STEP)]));

  for (const racer of first) {
    assert.deepEqual(outputsA.get(racer.id), outputsB.get(racer.id));
    assert.equal(racer.aiState.lane, second.find((other) => other.id === racer.id).aiState.lane);
    assert.equal(racer.aiState.mode, second.find((other) => other.id === racer.id).aiState.mode);
  }
});

test('five solo AI sustain forward progress through corners and traffic for a 20-second race simulation', () => {
  const racers = Array.from({ length: 5 }, (_, i) => {
    const slot = i + 1;
    const grid = track.gridPose(slot);
    const st = makeCarState();
    Object.assign(st, { x: grid.x, z: grid.z, theta: grid.theta, loc: track.locate(grid.x, grid.z, -1) });
    return {
      id: `ai-${slot}`, slot, st, spec: CARS[(i * 3 + 4) % CARS.length],
      prog: grid.s - track.L, prevS: grid.s, finished: false, aiProfile: aiProfile(i),
    };
  });
  const maximumLateralOffset = racers.map(() => 0);
  const recoveryTicks = racers.map(() => 0);

  for (let tick = 0; tick < 20 / STEP; tick++) {
    const snapshot = snapshotOf(racers);
    const inputs = new Map(racers.map((racer) => [racer.id, aiInput(racer, snapshot, track, STEP)]));
    for (const racer of racers) {
      stepCar(racer.st, racer.spec, inputs.get(racer.id), STEP, track);
      const beforeCollision = racer.st.loc.s;
      racer.prog += progressDelta(racer.prevS, beforeCollision);
      racer.prevS = beforeCollision;
    }

    for (let i = 0; i < racers.length; i++) {
      for (let j = i + 1; j < racers.length; j++) {
        collide(racers[i].st, racers[i].spec, racers[j].st, racers[j].spec);
        collide(racers[j].st, racers[j].spec, racers[i].st, racers[i].spec);
      }
    }
    for (let i = 0; i < racers.length; i++) {
      const racer = racers[i];
      racer.st.loc = track.locate(racer.st.x, racer.st.z, racer.st.hint);
      maximumLateralOffset[i] = Math.max(maximumLateralOffset[i], Math.abs(racer.st.loc.d));
      if (racer.aiState.recovering) recoveryTicks[i]++;
    }
  }

  racers.forEach((racer, i) => {
    assert.ok(racer.prog > 300, `${racer.aiProfile.name} made insufficient forward progress: ${racer.prog}`);
    assert.ok(racer.st.vf > 5, `${racer.aiProfile.name} was left crawling or pinned`);
    assert.ok(racer.st.vf >= 0, `${racer.aiProfile.name} moved backwards`);
    assert.ok(maximumLateralOffset[i] < 8, `${racer.aiProfile.name} left the road (max offset ${maximumLateralOffset[i]})`);
    assert.ok(recoveryTicks[i] / (1 / STEP) < 2, `${racer.aiProfile.name} remained in recovery too long`);
  });
});
