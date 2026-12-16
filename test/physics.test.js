import test from 'node:test';
import assert from 'node:assert/strict';
import { CARS } from '../public/js/cars.js';
import { aiInput, aiProfile } from '../public/js/ai.js';
import { makeCarState, NEUTRAL_INPUT, stepCar } from '../public/js/physics.js';
import { createTrackData } from '../public/js/track.js';

const track = createTrackData();
const STEP = 1 / 120;

function racerAtGrid(slot, carIndex) {
  const pose = track.gridPose(slot);
  const st = makeCarState();
  Object.assign(st, { x: pose.x, z: pose.z, theta: pose.theta });
  return {
    id: `ai-${slot}`,
    slot,
    st,
    spec: CARS[carIndex],
    aiProfile: aiProfile(slot - 1),
  };
}

test('neutral countdown input holds all six cars stationary without braking', () => {
  assert.deepEqual(NEUTRAL_INPUT, { steer: 0, throttle: 0, brake: 0, handbrake: false });
  const racers = Array.from({ length: 6 }, (_, slot) => racerAtGrid(slot, slot % CARS.length));
  const positions = racers.map(({ st }) => [st.x, st.z]);

  for (let tick = 0; tick < 4.5 / STEP; tick++) {
    for (const racer of racers) stepCar(racer.st, racer.spec, NEUTRAL_INPUT, STEP, track);
  }

  racers.forEach(({ st }, index) => {
    assert.equal(st.vf, 0);
    assert.equal(st.braking, false);
    assert.ok(Math.hypot(st.x - positions[index][0], st.z - positions[index][1]) < 1e-9);
  });
});

test('braking at zero speed never causes reverse acceleration or movement', () => {
  const racer = racerAtGrid(0, 0);
  const origin = [racer.st.x, racer.st.z];
  const brake = { steer: 0, throttle: 0, brake: 1, handbrake: false };

  for (let tick = 0; tick < 2 / STEP; tick++) stepCar(racer.st, racer.spec, brake, STEP, track);

  assert.equal(racer.st.vf, 0);
  assert.equal(racer.st.braking, false);
  assert.ok(Math.hypot(racer.st.x - origin[0], racer.st.z - origin[1]) < 1e-9);
});

test('braking slows forward motion to a stop without crossing into reverse', () => {
  const racer = racerAtGrid(0, 0);
  racer.st.vx = 0;
  racer.st.vz = 20;
  const brake = { steer: 0, throttle: 0, brake: 1, handbrake: false };

  for (let tick = 0; tick < 2 / STEP; tick++) stepCar(racer.st, racer.spec, brake, STEP, track);

  assert.ok(racer.st.vf >= 0, `expected nonnegative forward speed, got ${racer.st.vf}`);
  assert.ok(racer.st.vf < 20, `expected braking to reduce speed, got ${racer.st.vf}`);
});

test('all five solo AI profiles accelerate and gain forward track progress from the grid', () => {
  const racers = Array.from({ length: 5 }, (_, index) => racerAtGrid(index + 1, (index * 3 + 4) % CARS.length));
  const starts = racers.map((racer) => track.locate(racer.st.x, racer.st.z, -1).s);
  const progress = racers.map(() => 0);
  const previous = [...starts];

  for (let tick = 0; tick < 2 / STEP; tick++) {
    for (let index = 0; index < racers.length; index++) {
      const racer = racers[index];
      stepCar(racer.st, racer.spec, aiInput(racer, racers, track, STEP), STEP, track);
      let delta = racer.st.loc.s - previous[index];
      if (delta < -track.L / 2) delta += track.L;
      else if (delta > track.L / 2) delta -= track.L;
      progress[index] += delta;
      previous[index] = racer.st.loc.s;
    }
  }

  racers.forEach((racer, index) => {
    assert.ok(racer.st.vf > 0, `${racer.aiProfile.name} did not accelerate forward`);
    assert.ok(progress[index] > 8, `${racer.aiProfile.name} did not advance along the track`);
  });
});
