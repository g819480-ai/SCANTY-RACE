'use strict';
/**
 * Turbo Racers server
 *  - serves the static game from /public
 *  - serves three.js from node_modules at /vendor/three
 *  - WebSocket room server at /ws (2 players per room, join by short code)
 *
 * Environment: PORT (default 3000)
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 2;
const TOTAL_RACERS = 6;
const CAR_COUNT = 8;
const LAPS = 3;
const COUNTDOWN_MS = 5000;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const rooms = new Map(); // code -> room
let nextId = 1;

const app = express();
app.disable('x-powered-by');
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three', 'build'), { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });

// ------------------------------------------------------------------ helpers

function makeCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('could not allocate room code');
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function clampCar(n) {
  n = Number(n) | 0;
  return Math.max(0, Math.min(CAR_COUNT - 1, n));
}

function roomInfo(room, forId) {
  return {
    t: 'room',
    code: room.code,
    you: forId,
    host: room.hostId === forId,
    players: [...room.players.values()].map((p) => ({ id: p.id, car: p.car, host: p.id === room.hostId })),
  };
}

function broadcastRoom(room) {
  for (const p of room.players.values()) send(p.ws, roomInfo(room, p.id));
}

function broadcast(room, obj, exceptId) {
  const text = JSON.stringify(obj);
  for (const p of room.players.values()) {
    if (p.id !== exceptId && p.ws.readyState === 1) p.ws.send(text);
  }
}

function removePlayer(ws) {
  const room = ws.room;
  if (!room) return;
  ws.room = null;
  room.players.delete(ws.pid);

  if (room.hostId === ws.pid || room.players.size === 0) {
    broadcast(room, { t: 'closed' });
    for (const p of room.players.values()) p.ws.room = null;
    rooms.delete(room.code);
  } else {
    broadcast(room, { t: 'peer-left', id: ws.pid });
    room.state = 'lobby';
    broadcastRoom(room);
  }
}

// ------------------------------------------------------------------ sockets

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.pid = String(nextId++);
  ws.room = null;
  ws.msgCount = 0;
  ws.windowStart = Date.now();

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    // Basic flood protection: max 120 messages / second / socket.
    const now = Date.now();
    if (now - ws.windowStart > 1000) { ws.windowStart = now; ws.msgCount = 0; }
    if (++ws.msgCount > 120) return;

    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;

    const room = ws.room;

    switch (msg.t) {
      case 'ping':
        send(ws, { t: 'pong', c: msg.c, s: Date.now() });
        break;

      case 'create': {
        if (room) return;
        const code = makeCode();
        const r = { code, hostId: ws.pid, players: new Map(), state: 'lobby' };
        r.players.set(ws.pid, { id: ws.pid, ws, car: clampCar(msg.car) });
        rooms.set(code, r);
        ws.room = r;
        send(ws, roomInfo(r, ws.pid));
        break;
      }

      case 'join': {
        if (room) return;
        const code = String(msg.code || '').trim().toUpperCase();
        const r = rooms.get(code);
        if (!r) return send(ws, { t: 'err', msg: 'Room not found. Check the code.' });
        if (r.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Room is full.' });
        if (r.state !== 'lobby') return send(ws, { t: 'err', msg: 'That race has already started.' });
        r.players.set(ws.pid, { id: ws.pid, ws, car: clampCar(msg.car) });
        ws.room = r;
        broadcastRoom(r);
        break;
      }

      case 'car':
        if (!room) return;
        room.players.get(ws.pid).car = clampCar(msg.car);
        broadcastRoom(room);
        break;

      case 'start': {
        if (!room || room.hostId !== ws.pid) return;
        room.state = 'race';
        const players = [...room.players.values()].map((p, slot) => ({ id: p.id, car: p.car, slot, kind: 'human' }));
        for (let slot = players.length; slot < TOTAL_RACERS; slot++) {
          players.push({ id: `ai-${slot}`, car: (slot * 3 + 1) % CAR_COUNT, slot, kind: 'ai' });
        }
        broadcast(room, { t: 'start', startAt: Date.now() + COUNTDOWN_MS, laps: LAPS, players });
        break;
      }

      case 'lobby':
        if (room && room.hostId === ws.pid) room.state = 'lobby';
        break;

      case 'leave':
        removePlayer(ws);
        break;

      case 's': {
        // Car state: relay to the other player, tagged with the sender id.
        if (!room) return;
        msg.id = ws.pid;
        broadcast(room, msg, ws.pid);
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

// Drop dead connections.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`Turbo Racers listening on port ${PORT}`);
});

module.exports = { server, rooms };
