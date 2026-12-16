'use strict';

/**
 * Turbo Racers server.
 * Human driving remains client-predicted for responsiveness, while the server
 * owns validated human race state, AI simulation, collisions, progress, and
 * reconnect restoration.
 */
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt } from 'node:crypto';
import express from 'express';
import { WebSocketServer } from 'ws';
import { CARS } from './public/js/cars.js';
import { createTrackData } from './public/js/track.js';
import { makeCarState, stepCar, collide } from './public/js/physics.js';
import { aiInput, aiProfile } from './public/js/ai.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 2;
const TOTAL_RACERS = 6;
const CAR_COUNT = 8;
const LAPS = 3;
const COUNTDOWN_MS = 5000;
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS || 30000);
const SIM_STEP = 1 / 60;
const SNAPSHOT_INTERVAL_MS = 50;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_COORDINATE = 2000;
const PACKET_MAX_SPEED_FACTOR = 1.6;
const PACKET_DISTANCE_BUFFER = 5;

const rooms = new Map();
let nextConnectionId = 1;
let nextPlayerId = 1;

const app = express();
app.disable('x-powered-by');
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three', 'build'), { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });

function makeCode() {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('could not allocate room code');
}

function makeToken() { return randomBytes(24).toString('hex'); }
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj, exceptId) {
  const text = JSON.stringify(obj);
  for (const player of room.players.values()) {
    if (player.id !== exceptId && player.ws?.readyState === 1) player.ws.send(text);
  }
}

function clampCar(value) {
  const car = Number(value) | 0;
  return Math.max(0, Math.min(CAR_COUNT - 1, car));
}

function finite(value) { return Number.isFinite(Number(value)); }
function numberOr(value, fallback = 0) { return finite(value) ? Number(value) : fallback; }
function clampInput(value) { return finite(value) ? Math.max(-1, Math.min(1, Number(value))) : 0; }
function wrapAngle(value) { return Math.atan2(Math.sin(value), Math.cos(value)); }

function participantList(room) {
  const humans = [...room.players.values()].map((player, slot) => ({
    id: player.id, car: player.car, slot, kind: 'human', host: player.id === room.hostId,
  }));
  for (let slot = humans.length; slot < TOTAL_RACERS; slot++) {
    humans.push({ id: `ai-${slot}`, car: (slot * 3 + 1) % CAR_COUNT, slot, kind: 'ai' });
  }
  return humans;
}

function roomInfo(room, playerId) {
  const player = room.players.get(playerId);
  return {
    t: 'room', code: room.code, you: playerId, token: player?.token,
    host: room.hostId === playerId,
    players: [...room.players.values()].filter((item) => item.connected).map((item) => ({
      id: item.id, car: item.car, host: item.id === room.hostId,
    })),
  };
}

function broadcastRoom(room) {
  for (const player of room.players.values()) if (player.connected) send(player.ws, roomInfo(room, player.id));
}

function makeRaceState(room, participant) {
  const st = makeCarState();
  const grid = room.track.gridPose(participant.slot);
  Object.assign(st, { x: grid.x, z: grid.z, theta: grid.theta, hint: -1, loc: null });
  return {
    id: participant.id, carIdx: participant.car, slot: participant.slot, spec: CARS[participant.car], st,
    prevS: grid.s, prog: grid.s - room.track.L, crossings: 0, best: 0,
    finished: false, finishTime: 0, lapStart: 0, lastAcceptedAt: 0, collisionLockUntil: 0,
  };
}

function makeAI(room, participant) {
  const race = makeRaceState(room, participant);
  return { ...race, aiProfile: aiProfile(Math.max(0, participant.slot - 1)) };
}

function updateProgress(room, racer, now) {
  const loc = racer.st.loc;
  if (!loc) return;
  let delta = loc.s - racer.prevS;
  if (delta < -room.track.L / 2) delta += room.track.L;
  else if (delta > room.track.L / 2) delta -= room.track.L;
  racer.prevS = loc.s;
  racer.prog += delta;

  const crossings = racer.prog >= 0 ? Math.floor(racer.prog / room.track.L) + 1 : 0;
  if (crossings > racer.crossings) {
    const lapTime = racer.crossings >= 1 ? (now - racer.lapStart) / 1000 : 0;
    if (lapTime > 0 && (!racer.best || lapTime < racer.best)) racer.best = lapTime;
    racer.lapStart = now;
    racer.crossings = crossings;
  }
  if (!racer.finished && racer.prog >= LAPS * room.track.L) {
    racer.finished = true;
    racer.finishTime = Math.max(0, (now - room.startAt) / 1000);
  }
}

function initializeRace(room) {
  room.raceParticipants = participantList(room);
  room.humans = room.raceParticipants.filter((p) => p.kind === 'human').map((p) => {
    const player = room.players.get(p.id);
    player.race = makeRaceState(room, p);
    return player.race;
  });
  room.ai = room.raceParticipants.filter((p) => p.kind === 'ai').map((p) => makeAI(room, p));
}

function startRace(room) {
  room.state = 'race';
  room.startAt = Date.now() + COUNTDOWN_MS;
  room.lastSnapshot = 0;
  initializeRace(room);
  broadcast(room, { t: 'start', startAt: room.startAt, laps: LAPS, players: room.raceParticipants });
}

function allRacers(room) { return [...room.humans, ...room.ai]; }
function isRaceComplete(room) { return allRacers(room).length > 0 && allRacers(room).every((racer) => racer.finished); }

function payload(racer) {
  return {
    id: racer.id, slot: racer.slot, car: racer.carIdx,
    x: Number(racer.st.x.toFixed(3)), z: Number(racer.st.z.toFixed(3)),
    th: Number(racer.st.theta.toFixed(4)), vx: Number(racer.st.vx.toFixed(3)), vz: Number(racer.st.vz.toFixed(3)),
    st: Number(racer.st.steer.toFixed(3)), vf: Number(racer.st.vf.toFixed(3)), vr: Number(racer.st.vr.toFixed(3)),
    br: racer.st.braking ? 1 : 0, p: Number(racer.prog.toFixed(3)), b: Number(racer.best.toFixed(3)),
    f: racer.finished ? 1 : 0, ft: Number(racer.finishTime.toFixed(3)),
  };
}

function broadcastSnapshots(room, now) {
  if (now - room.lastSnapshot < SNAPSHOT_INTERVAL_MS) return;
  room.lastSnapshot = now;
  broadcast(room, { t: 'ai', at: now, racers: room.ai.map(payload) });
  broadcast(room, { t: 'state', at: now, racers: allRacers(room).map(payload) });
}

function sendRaceState(ws, room) {
  send(ws, { t: 'state', at: Date.now(), racers: allRacers(room).map(payload) });
}

function validateMovement(room, player, msg, now) {
  const race = player.race;
  if (!race) return null;
  const values = ['x', 'z', 'th', 'vx', 'vz', 'st', 'vf', 'vr'];
  if (!values.every((key) => finite(msg[key]))) return null;
  const x = Number(msg.x), z = Number(msg.z), theta = Number(msg.th);
  const vx = Number(msg.vx), vz = Number(msg.vz), steer = Number(msg.st);
  const vf = Number(msg.vf), vr = Number(msg.vr);
  if ([x, z, theta, vx, vz, steer, vf, vr].some((value) => !Number.isFinite(value))) return null;
  if (Math.abs(x) > MAX_COORDINATE || Math.abs(z) > MAX_COORDINATE || Math.abs(vx) > 120 || Math.abs(vz) > 120) return null;
  if (Math.hypot(vx, vz) > (race.spec.top / 3.6) * PACKET_MAX_SPEED_FACTOR + 8) return null;

  const elapsed = Math.max(0.05, Math.min(0.5, (now - (race.lastAcceptedAt || now)) / 1000));
  const maxDistance = Math.hypot(vx, vz) * elapsed + PACKET_DISTANCE_BUFFER;
  if (Math.hypot(x - race.st.x, z - race.st.z) > maxDistance) return null;
  if (now < race.collisionLockUntil && Math.hypot(x - race.st.x, z - race.st.z) > 1.5) return null;

  const loc = room.track.locate(x, z, race.st.hint);
  const next = {
    x, z, theta: wrapAngle(theta), vx, vz,
    steer: clampInput(steer), vf, vr, braking: !!msg.br,
    hint: loc.idx, loc,
  };
  return next;
}

function acceptHumanState(room, player, msg, now) {
  const next = validateMovement(room, player, msg, now);
  if (!next) return false;
  const race = player.race;
  Object.assign(race.st, next);
  updateProgress(room, race, now);
  race.lastAcceptedAt = now;
  player.lastInputAt = now;
  return true;
}

function tickRoom(room, now) {
  if (room.state !== 'race' || now < room.startAt) return;
  const nearby = allRacers(room);
  // Every AI plans from the same pre-step state. Passing decisions must not see
  // partially updated positions merely because an AI happened to be iterated first.
  const decisionSnapshot = nearby.map((racer) => ({
    id: racer.id, slot: racer.slot, finished: racer.finished, prog: racer.prog,
    st: {
      ...racer.st,
      loc: racer.st.loc || room.track.locate(racer.st.x, racer.st.z, racer.st.hint),
    },
  }));
  const aiInputs = new Map();
  for (const racer of room.ai) {
    if (racer.finished) continue;
    aiInputs.set(racer.id, aiInput(racer, decisionSnapshot, room.track, SIM_STEP));
  }
  for (const racer of room.ai) {
    if (racer.finished) continue;
    const input = aiInputs.get(racer.id);
    stepCar(racer.st, racer.spec, input, SIM_STEP, room.track);
    updateProgress(room, racer, now);
  }

  // Resolve the same shared collision response for every pair. Both sides are
  // pushed so all clients receive the same authoritative result.
  const racers = allRacers(room);
  for (let i = 0; i < racers.length; i++) {
    for (let j = i + 1; j < racers.length; j++) {
      const firstHit = collide(racers[i].st, racers[i].spec, racers[j].st, racers[j].spec);
      const secondHit = collide(racers[j].st, racers[j].spec, racers[i].st, racers[i].spec);
      if (firstHit || secondHit) {
        if (racers[i].collisionLockUntil !== undefined) racers[i].collisionLockUntil = now + 150;
        if (racers[j].collisionLockUntil !== undefined) racers[j].collisionLockUntil = now + 150;
      }
      racers[i].st.loc = room.track.locate(racers[i].st.x, racers[i].st.z, racers[i].st.hint);
      racers[j].st.loc = room.track.locate(racers[j].st.x, racers[j].st.z, racers[j].st.hint);
    }
  }
  for (const human of room.humans) updateProgress(room, human, now);
  broadcastSnapshots(room, now);
  if (room.state === 'race' && isRaceComplete(room)) {
    room.state = 'results';
    broadcast(room, { t: 'race-complete', at: now });
  }
}

function disconnectPlayer(ws, explicit = false) {
  const room = ws.room;
  const player = room?.players.get(ws.playerId);
  if (!room || !player || player.ws !== ws) return;
  ws.room = null;
  player.ws = null;
  player.connected = false;
  player.disconnectedAt = Date.now();

  if (explicit) {
    room.players.delete(player.id);
    if (room.hostId === player.id) {
      broadcast(room, { t: 'closed' });
      rooms.delete(room.code);
      return;
    }
    broadcast(room, { t: 'peer-left', id: player.id });
    if (room.state === 'lobby') broadcastRoom(room);
  } else {
    broadcast(room, { t: 'peer-disconnected', id: player.id });
  }
}

function handleExpiredPlayer(room, player) {
  room.players.delete(player.id);
  broadcast(room, { t: 'peer-left', id: player.id });
  if (room.hostId === player.id) {
    const successor = [...room.players.values()].find((candidate) => candidate.connected);
    if (successor) {
      room.hostId = successor.id;
      broadcastRoom(room);
    } else {
      rooms.delete(room.code);
    }
  } else if (room.state === 'lobby') {
    broadcastRoom(room);
  }
}

function reapRooms(now) {
  for (const room of rooms.values()) {
    for (const player of [...room.players.values()]) {
      if (!player.connected && now - player.disconnectedAt > RECONNECT_GRACE_MS) handleExpiredPlayer(room, player);
    }
    if (!room.players.size) rooms.delete(room.code);
  }
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.connectionId = String(nextConnectionId++);
  ws.room = null;
  ws.playerId = null;
  ws.msgCount = 0;
  ws.windowStart = Date.now();

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data) => {
    const now = Date.now();
    if (now - ws.windowStart > 1000) { ws.windowStart = now; ws.msgCount = 0; }
    if (++ws.msgCount > 120) return;

    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;

    const room = ws.room;
    const player = room?.players.get(ws.playerId);
    switch (msg.t) {
      case 'ping':
        send(ws, { t: 'pong', c: msg.c, s: Date.now() });
        break;
      case 'create': {
        if (room) return;
        const code = makeCode();
        const id = `p-${nextPlayerId++}`;
        const record = { id, ws, token: makeToken(), car: clampCar(msg.car), connected: true, race: null, disconnectedAt: 0 };
        const created = { code, hostId: id, players: new Map([[id, record]]), state: 'lobby', track: createTrackData(), humans: [], ai: [], raceParticipants: [], startAt: 0, lastSnapshot: 0 };
        rooms.set(code, created); ws.room = created; ws.playerId = id; send(ws, roomInfo(created, id));
        break;
      }
      case 'join': {
        if (room) return;
        const code = String(msg.code || '').trim().toUpperCase();
        const target = rooms.get(code);
        if (!target) return send(ws, { t: 'err', msg: 'Room not found. Check the code.' });
        if (target.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Room is full.' });
        if (target.state !== 'lobby') return send(ws, { t: 'err', msg: 'That race has already started.' });
        const id = `p-${nextPlayerId++}`;
        const record = { id, ws, token: makeToken(), car: clampCar(msg.car), connected: true, race: null, disconnectedAt: 0 };
        target.players.set(id, record); ws.room = target; ws.playerId = id; broadcastRoom(target);
        break;
      }
      case 'reconnect': {
        if (room) return;
        const target = rooms.get(String(msg.code || '').trim().toUpperCase());
        const reconnecting = [...(target?.players.values() || [])].find((item) => item.token === msg.token);
        if (!target || !reconnecting || (reconnecting.connected && reconnecting.ws !== ws)) return send(ws, { t: 'err', msg: 'Reconnect session expired.' });
        reconnecting.ws = ws; reconnecting.connected = true; reconnecting.disconnectedAt = 0;
        ws.room = target; ws.playerId = reconnecting.id;
        send(ws, roomInfo(target, reconnecting.id));
        if (target.state === 'race') {
          send(ws, { t: 'start', startAt: target.startAt, laps: LAPS, players: target.raceParticipants });
          sendRaceState(ws, target);
        }
        break;
      }
      case 'car':
        if (player && room.state === 'lobby') { player.car = clampCar(msg.car); broadcastRoom(room); }
        break;
      case 'start':
        if (player && room.hostId === player.id && room.state === 'lobby') startRace(room);
        break;
      case 'lobby':
        if (player && room.hostId === player.id && room.state === 'results') {
          room.state = 'lobby'; room.humans = []; room.ai = []; room.raceParticipants = [];
          for (const candidate of room.players.values()) candidate.race = null;
          broadcastRoom(room);
        }
        break;
      case 'leave':
        disconnectPlayer(ws, true);
        break;
      case 's':
        if (player && room.state === 'race') {
          if (acceptHumanState(room, player, msg, now)) {
            broadcast(room, { t: 's', ...payload(player.race), at: now }, player.id);
          }
        }
        break;
      default:
        break;
    }
  });
  ws.on('close', () => disconnectPlayer(ws));
  ws.on('error', () => disconnectPlayer(ws));
});

const simulation = process.env.TEST_SERVER_MODULE ? null : setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) tickRoom(room, now);
  reapRooms(now);
}, Math.round(SIM_STEP * 1000));

const heartbeat = process.env.TEST_SERVER_MODULE ? null : setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

function shutdown() {
  if (simulation) clearInterval(simulation);
  if (heartbeat) clearInterval(heartbeat);
  server.close();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

if (!process.env.TEST_SERVER_MODULE) server.listen(PORT, () => console.log(`Turbo Racers listening on port ${PORT}`));

export { server, rooms, validateMovement, acceptHumanState, tickRoom, isRaceComplete, RECONNECT_GRACE_MS };
