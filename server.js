'use strict';

/**
 * Turbo Racers server.
 * Human controls remain client-predicted for responsiveness. AI racers,
 * participant slots, room tokens, and AI snapshots are server-owned.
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
const RECONNECT_GRACE_MS = 30000;
const SIM_STEP = 1 / 60;
const SNAPSHOT_INTERVAL_MS = 50;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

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

function makeToken() {
  return randomBytes(24).toString('hex');
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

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

function clampInput(value) {
  return Number.isFinite(Number(value)) ? Math.max(-1, Math.min(1, Number(value))) : 0;
}

function participantList(room) {
  const humans = [...room.players.values()].map((player, slot) => ({
    id: player.id,
    car: player.car,
    slot,
    kind: 'human',
    host: player.id === room.hostId,
  }));
  for (let slot = humans.length; slot < TOTAL_RACERS; slot++) {
    humans.push({ id: `ai-${slot}`, car: (slot * 3 + 1) % CAR_COUNT, slot, kind: 'ai' });
  }
  return humans;
}

function roomInfo(room, playerId) {
  const player = room.players.get(playerId);
  return {
    t: 'room',
    code: room.code,
    you: playerId,
    token: player?.token,
    host: room.hostId === playerId,
    players: [...room.players.values()].filter((item) => item.connected).map((item) => ({
      id: item.id,
      car: item.car,
      host: item.id === room.hostId,
    })),
  };
}

function broadcastRoom(room) {
  for (const player of room.players.values()) {
    if (player.connected) send(player.ws, roomInfo(room, player.id));
  }
}

function makeAI(room, participant) {
  const st = makeCarState();
  const grid = room.track.gridPose(participant.slot);
  Object.assign(st, { x: grid.x, z: grid.z, theta: grid.theta, hint: -1, loc: null });
  return {
    id: participant.id,
    carIdx: participant.car,
    slot: participant.slot,
    spec: CARS[participant.car],
    aiProfile: aiProfile(Math.max(0, participant.slot - 1)),
    st,
    prevS: grid.s,
    prog: grid.s - room.track.L,
    crossings: 0,
    best: 0,
    finished: false,
    finishTime: 0,
  };
}

function startRace(room) {
  room.state = 'race';
  room.startAt = Date.now() + COUNTDOWN_MS;
  room.raceParticipants = participantList(room);
  room.ai = room.raceParticipants.filter((participant) => participant.kind === 'ai').map((participant) => makeAI(room, participant));
  broadcast(room, { t: 'start', startAt: room.startAt, laps: LAPS, players: room.raceParticipants });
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
    racer.finishTime = (now - room.startAt) / 1000;
  }
}

function humanShadows(room) {
  return [...room.players.values()]
    .filter((player) => player.connected && player.snapshot)
    .map((player) => player.snapshot);
}

function tickRoom(room, now) {
  if (room.state !== 'race' || now < room.startAt) return;
  const humans = humanShadows(room);
  const nearby = [...room.ai, ...humans];

  for (const racer of room.ai) {
    if (racer.finished) continue;
    const input = aiInput(racer, nearby, room.track, SIM_STEP);
    stepCar(racer.st, racer.spec, input, SIM_STEP, room.track);
    updateProgress(room, racer, now);
  }

  for (let i = 0; i < room.ai.length; i++) {
    for (let j = i + 1; j < room.ai.length; j++) {
      collide(room.ai[i].st, room.ai[i].spec, room.ai[j].st, room.ai[j].spec);
      collide(room.ai[j].st, room.ai[j].spec, room.ai[i].st, room.ai[i].spec);
    }
  }

  if (now - room.lastSnapshot >= SNAPSHOT_INTERVAL_MS) {
    room.lastSnapshot = now;
    broadcast(room, {
      t: 'ai',
      at: now,
      racers: room.ai.map((racer) => ({
        id: racer.id,
        slot: racer.slot,
        car: racer.carIdx,
        x: Number(racer.st.x.toFixed(3)),
        z: Number(racer.st.z.toFixed(3)),
        th: Number(racer.st.theta.toFixed(4)),
        vx: Number(racer.st.vx.toFixed(3)),
        vz: Number(racer.st.vz.toFixed(3)),
        st: Number(racer.st.steer.toFixed(3)),
        vf: Number(racer.st.vf.toFixed(3)),
        vr: Number(racer.st.vr.toFixed(3)),
        br: racer.st.braking ? 1 : 0,
        p: Number(racer.prog.toFixed(3)),
        b: Number(racer.best.toFixed(3)),
        f: racer.finished ? 1 : 0,
        ft: Number(racer.finishTime.toFixed(3)),
      })),
    });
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

function reapRooms(now) {
  for (const room of rooms.values()) {
    for (const player of [...room.players.values()]) {
      if (!player.connected && now - player.disconnectedAt > RECONNECT_GRACE_MS) {
        room.players.delete(player.id);
        broadcast(room, { t: 'peer-left', id: player.id });
      }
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
        const playerRecord = { id, ws, token: makeToken(), car: clampCar(msg.car), connected: true, snapshot: null, disconnectedAt: 0 };
        const created = { code, hostId: id, players: new Map([[id, playerRecord]]), state: 'lobby', track: createTrackData(), ai: [], raceParticipants: [], startAt: 0, lastSnapshot: 0 };
        rooms.set(code, created);
        ws.room = created;
        ws.playerId = id;
        send(ws, roomInfo(created, id));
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
        const record = { id, ws, token: makeToken(), car: clampCar(msg.car), connected: true, snapshot: null, disconnectedAt: 0 };
        target.players.set(id, record);
        ws.room = target;
        ws.playerId = id;
        broadcastRoom(target);
        break;
      }

      case 'reconnect': {
        if (room) return;
        const target = rooms.get(String(msg.code || '').toUpperCase());
        const reconnecting = [...(target?.players.values() || [])].find((item) => item.token === msg.token);
        if (!target || !reconnecting || (reconnecting.connected && reconnecting.ws !== ws)) {
          return send(ws, { t: 'err', msg: 'Reconnect session expired.' });
        }
        reconnecting.ws = ws;
        reconnecting.connected = true;
        reconnecting.disconnectedAt = 0;
        reconnecting.car = clampCar(msg.car ?? reconnecting.car);
        ws.room = target;
        ws.playerId = reconnecting.id;
        send(ws, roomInfo(target, reconnecting.id));
        if (target.state === 'race') {
          send(ws, { t: 'start', startAt: target.startAt, laps: LAPS, players: target.raceParticipants });
          send(ws, { t: 'ai', at: Date.now(), racers: target.ai.map((racer) => ({ id: racer.id, slot: racer.slot, car: racer.carIdx, x: racer.st.x, z: racer.st.z, th: racer.st.theta, vx: racer.st.vx, vz: racer.st.vz, st: racer.st.steer, vf: racer.st.vf, vr: racer.st.vr, br: racer.st.braking ? 1 : 0, p: racer.prog, b: racer.best, f: racer.finished ? 1 : 0, ft: racer.finishTime })) });
        }
        break;
      }

      case 'car':
        if (!player || room.state !== 'lobby') return;
        player.car = clampCar(msg.car);
        broadcastRoom(room);
        break;

      case 'start':
        if (!player || room.hostId !== player.id || room.state !== 'lobby') return;
        startRace(room);
        break;

      case 'lobby':
        if (player && room.hostId === player.id) {
          room.state = 'lobby';
          room.ai = [];
          room.raceParticipants = [];
          broadcastRoom(room);
        }
        break;

      case 'leave':
        disconnectPlayer(ws, true);
        break;

      case 's': {
        if (!player || room.state !== 'race') return;
        const snapshot = {
          x: Number(msg.x) || 0,
          z: Number(msg.z) || 0,
          theta: Number(msg.th) || 0,
          vx: Number(msg.vx) || 0,
          vz: Number(msg.vz) || 0,
          steer: clampInput(msg.st),
          vf: Number(msg.vf) || 0,
          vr: Number(msg.vr) || 0,
          braking: !!msg.br,
        };
        snapshot.loc = room.track.locate(snapshot.x, snapshot.z, -1);
        player.snapshot = snapshot;
        broadcast(room, { ...msg, t: 's', id: player.id }, player.id);
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => disconnectPlayer(ws));
  ws.on('error', () => disconnectPlayer(ws));
});

const simulation = setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) tickRoom(room, now);
  reapRooms(now);
}, Math.round(SIM_STEP * 1000));

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

function shutdown() {
  clearInterval(simulation);
  clearInterval(heartbeat);
  server.close();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, () => console.log(`Turbo Racers listening on port ${PORT}`));

export { server, rooms };
