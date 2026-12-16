import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

const port = 4317;
let serverProcess;

function openSocket() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function inbox(ws) {
  const queue = [];
  const waiters = [];
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const index = waiters.findIndex((waiter) => waiter.type === message.t);
    if (index >= 0) {
      const waiter = waiters.splice(index, 1)[0];
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else queue.push(message);
  });
  return {
    next(type, timeout = 8000) {
      const index = queue.findIndex((message) => message.t === type);
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeout);
        waiters.push({ type, resolve, timer });
      });
    },
  };
}

function send(ws, message) { ws.send(JSON.stringify(message)); }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

before(async () => {
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: String(port), RECONNECT_GRACE_MS: '250' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {}
    await delay(50);
  }
  throw new Error('test server did not start');
});

after(() => serverProcess?.kill('SIGTERM'));

test('six racers and identical authoritative AI snapshots reach both clients', async () => {
  const a = await openSocket(); const ai = inbox(a);
  send(a, { t: 'create', car: 1 });
  let b;
  try {
    const room = await ai.next('room');
    b = await openSocket(); const bi = inbox(b);
    send(b, { t: 'join', code: room.code, car: 2 });
    await bi.next('room'); await ai.next('room');
    send(a, { t: 'start' });
    const startA = await ai.next('start'); const startB = await bi.next('start');
    assert.equal(startA.players.length, 6);
    assert.equal(startB.players.length, 6);
    assert.equal(startA.players.filter((p) => p.kind === 'ai').length, 4);
    const snapshotA = await ai.next('ai');
    const snapshotB = await bi.next('ai');
    assert.deepEqual(snapshotA.racers, snapshotB.racers);
    assert.equal(snapshotA.racers.length, 4);
    assert.ok(snapshotA.racers.every((racer) => racer.vf > 0), 'all private multiplayer AI racers should accelerate forward after GO');
    const nextProgress = async (next) => {
      for (let tries = 0; tries < 24; tries++) {
        const message = await next('ai');
        if (message.at > snapshotA.at && snapshotA.racers.every((racer) => {
          const later = message.racers.find((candidate) => candidate.id === racer.id);
          return later && later.p > racer.p;
        })) return message;
      }
      throw new Error('private multiplayer AI did not publish a progress-advanced snapshot');
    };
    const advanceA = await nextProgress(ai.next);
    let advanceB = await bi.next('ai');
    for (let tries = 0; advanceB.at < advanceA.at && tries < 24; tries++) advanceB = await bi.next('ai');
    assert.equal(advanceB.at, advanceA.at, 'both clients should receive the same later authoritative tick');
    assert.deepEqual(advanceA.racers, advanceB.racers);
    for (const racer of snapshotA.racers) {
      const later = advanceA.racers.find((candidate) => candidate.id === racer.id);
      assert.ok(later.p > racer.p, `${racer.id} should continue advancing after GO`);
    }
    const stateA = await ai.next('state');
    const stateB = await bi.next('state');
    assert.equal(stateA.racers.length, 6);
    assert.deepEqual(stateA.racers, stateB.racers);
  } finally {
    a.close(); b?.close();
  }
});

test('invalid movement packets are rejected and cannot teleport a human', async () => {
  const a = await openSocket(); const inboxA = inbox(a);
  send(a, { t: 'create', car: 0 });
  const room = await inboxA.next('room');
  send(a, { t: 'start' });
  await inboxA.next('start');
  await inboxA.next('state');
  send(a, { t: 's', x: 9999, z: 9999, th: 0, vx: 999, vz: 999, st: 0, vf: 999, vr: 0, br: 0 });
  const state = await inboxA.next('state');
  const human = state.racers.find((r) => r.id === room.you);
  assert.ok(human);
  assert.ok(Math.abs(human.x) < 2000 && Math.abs(human.z) < 2000);
  a.close();
});

test('valid reconnect restores the same human race state', async () => {
  const a = await openSocket(); const ia = inbox(a);
  send(a, { t: 'create', car: 3 });
  const room = await ia.next('room');
  send(a, { t: 'start' });
  await ia.next('start');
  const before = await ia.next('state');
  const ownBefore = before.racers.find((r) => r.id === room.you);
  a.terminate();
  await delay(60);
  const restored = await openSocket(); const ir = inbox(restored);
  send(restored, { t: 'reconnect', code: room.code, token: room.token });
  const restoredRoom = await ir.next('room');
  await ir.next('start');
  const after = await ir.next('state');
  const ownAfter = after.racers.find((r) => r.id === room.you);
  assert.equal(restoredRoom.you, room.you);
  assert.equal(ownAfter.x, ownBefore.x);
  assert.equal(ownAfter.z, ownBefore.z);
  assert.equal(ownAfter.p, ownBefore.p);
  restored.close();
});

test('disconnected host is migrated after grace period', async () => {
  const host = await openSocket(); const hi = inbox(host);
  send(host, { t: 'create', car: 0 });
  const room = await hi.next('room');
  const peer = await openSocket(); const pi = inbox(peer);
  send(peer, { t: 'join', code: room.code, car: 1 });
  await pi.next('room'); await hi.next('room');
  host.terminate();
  await delay(500);
  const migrated = await pi.next('room');
  assert.equal(migrated.host, true);
  assert.equal(migrated.players.length, 1);
  peer.close();
});

test('a single finished racer does not satisfy race completion', async () => {
  const moduleUrl = new URL('../server.js', import.meta.url);
  const previous = process.env.TEST_SERVER_MODULE;
  process.env.TEST_SERVER_MODULE = '1';
  const serverModule = await import(`${moduleUrl.href}?test=${Date.now()}`);
  if (previous === undefined) delete process.env.TEST_SERVER_MODULE; else process.env.TEST_SERVER_MODULE = previous;
  const room = { humans: [{ finished: true }], ai: [{ finished: false }, { finished: true }] };
  assert.equal(serverModule.isRaceComplete(room), false);
  room.ai[0].finished = true;
  assert.equal(serverModule.isRaceComplete(room), true);
});
