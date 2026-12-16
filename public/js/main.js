import * as THREE from 'three';
import { CARS, ratings, buildCar } from './cars.js';
import { createTrackData, buildTrackVisuals } from './track.js';
import { makeCarState, stepCar, collide, lerpAngle, NEUTRAL_INPUT } from './physics.js';
import { Input } from './input.js';
import { Net } from './net.js';
import { Sound } from './audio.js';
import { aiInput, aiProfile } from './ai.js';

const $ = (id) => document.getElementById(id);
const STEP = 1 / 120;
const SEND_INTERVAL = 50; // ms (20 Hz)

// ---------------------------------------------------------------- renderer / scene
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87b8e8);
scene.fog = new THREE.Fog(0x87b8e8, 140, 620);

const camera = new THREE.PerspectiveCamera(62, 1, 0.5, 1500);

scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x3a5a2a, 0.95));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(60, 90, 40);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 260 });
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

const track = createTrackData();
buildTrackVisuals(track, scene);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const portraitTouch = h > w && matchMedia('(pointer: coarse)').matches;
  $('rotate').hidden = !portraitTouch;
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- game state
const net = new Net();
const G = {
  phase: 'menu',        // menu | countdown | racing
  online: false,
  youId: 'me',
  isHost: true,
  roomCode: '',
  players: [],
  racers: new Map(),
  me: null,
  startAt: 0,
  laps: 3,
  lastSend: 0,
  lastBeep: -1,
  bannerText: '',
  bannerUntil: 0,
  resultsShown: false,
  raceComplete: false,
  hostNotifiedLobby: false,
};

const serverNow = () => (G.online ? net.serverNow() : Date.now());
const spec = (r) => CARS[r.carIdx];

function selectedCar() {
  const v = parseInt(localStorage.getItem('tr_car') || '0', 10);
  return Number.isFinite(v) ? Math.max(0, Math.min(CARS.length - 1, v)) : 0;
}

function makeRacer(id, carIdx, slot, isMe) {
  const isAI = id.startsWith('ai-');
  const r = {
    id, carIdx, slot, isMe, isAI,
    kind: isAI ? 'ai' : 'human',
    aiProfile: isAI ? aiProfile(Math.max(0, slot - 1)) : null,
    spec: CARS[carIdx],
    mesh: null,
    st: makeCarState(),
    prog: 0, prevS: 0, crossings: 0,
    finished: false, finishTime: 0, best: 0, lapStart: 0,
    target: null, spin: 0, camHeading: 0,
  };
  attachMesh(r);
  placeOnGrid(r);
  return r;
}

function attachMesh(r) {
  if (r.mesh) scene.remove(r.mesh);
  r.mesh = buildCar(CARS[r.carIdx]);
  scene.add(r.mesh);
  syncMesh(r, 0);
}

function placeOnGrid(r) {
  const g = track.gridPose(r.slot);
  Object.assign(r.st, { x: g.x, z: g.z, theta: g.theta, vx: 0, vz: 0, steer: 0, yaw: 0, vf: 0, vr: 0, hint: -1, loc: null, braking: false });
  r.prevS = g.s;
  r.prog = g.s - track.L;
  r.crossings = 0;
  r.finished = false;
  r.finishTime = 0;
  r.best = 0;
  r.lapStart = 0;
  r.target = null;
  r.camHeading = g.theta;
  syncMesh(r, 0);
}

function removeRacer(r) {
  if (r.mesh) scene.remove(r.mesh);
  G.racers.delete(r.id);
}

function clearRacers() {
  for (const r of [...G.racers.values()]) removeRacer(r);
  G.me = null;
}

function ensureSolo() {
  clearRacers();
  G.online = false;
  G.youId = 'me';
  G.isHost = true;
  G.me = makeRacer('me', selectedCar(), 0, true);
  G.racers.set('me', G.me);
  for (let slot = 1; slot < 6; slot++) {
    const r = makeRacer(`ai-${slot}`, (slot * 3 + 1) % CARS.length, slot, false);
    G.racers.set(r.id, r);
  }
}

function syncMesh(r, dt) {
  const st = r.st, m = r.mesh;
  m.position.set(st.x, 0, st.z);
  m.rotation.y = st.theta;
  m.rotation.z = THREE.MathUtils.clamp(-st.vr * 0.004, -0.06, 0.06);
  const ud = m.userData;
  r.spin += (st.vf / ud.wheelR) * dt;
  for (const s of ud.spinners) s.rotation.x = r.spin;
  for (const p of ud.front) p.rotation.y = -st.steer * 0.45;
  ud.tailMat.emissiveIntensity = st.braking ? 1.6 : 0.25;
}

// ---------------------------------------------------------------- UI helpers
function setStatus(t) { $('status').textContent = t || ''; }

function showMenu(part) {
  $('menu').hidden = false;
  $('menuMain').hidden = part !== 'main';
  $('menuLobby').hidden = part !== 'lobby';
  $('hud').hidden = true;
  $('touch').hidden = true;
  $('results').hidden = true;
}

function showRaceUI() {
  $('menu').hidden = true;
  $('hud').hidden = false;
  $('touch').hidden = false;
  $('results').hidden = true;
}

function refreshGarage() {
  const c = CARS[selectedCar()];
  const r = ratings(c);
  $('carName').textContent = c.name;
  $('carTag').textContent = c.tagline;
  $('carSwatch').style.background = '#' + c.color.toString(16).padStart(6, '0');
  $('barSpeed').style.width = r.speed * 100 + '%';
  $('barAccel').style.width = r.accel * 100 + '%';
  $('barHandling').style.width = r.handling * 100 + '%';
}

function changeCar(dir) {
  const idx = (selectedCar() + dir + CARS.length) % CARS.length;
  localStorage.setItem('tr_car', String(idx));
  refreshGarage();
  if (G.me) { G.me.carIdx = idx; G.me.spec = CARS[idx]; attachMesh(G.me); placeMeshOnly(G.me); }
  if (G.online && net.open) net.send({ t: 'car', car: idx });
}

function placeMeshOnly(r) { syncMesh(r, 0); }

function renderLobby() {
  $('roomCode').textContent = G.roomCode;
  const rows = G.players.map((p) => {
    const you = p.id === G.youId;
    return `<div>${you ? 'You' : 'Friend'}${p.host ? ' (host)' : ''}: <b>${CARS[p.car].name}</b></div>`;
  });
  if (G.players.length < 2) rows.push('<div class="muted">Waiting for a friend to join... Four AI racers join every race.</div>');
  $('players').innerHTML = rows.join('');
  $('btnStart').hidden = !G.isHost;
  $('btnStart').textContent = G.players.length >= 2 ? 'Start race' : 'Start (practice alone)';
  $('waitHost').hidden = G.isHost;
}

// ---------------------------------------------------------------- networking flow
async function ensureConnected() {
  if (net.open) return;
  setStatus('Connecting...');
  await net.connect();
}

async function createRoom() {
  Sound.init();
  try {
    await ensureConnected();
    net.send({ t: 'create', car: selectedCar() });
    setStatus('Creating room...');
  } catch (e) { setStatus(e.message); }
}

async function joinRoom() {
  Sound.init();
  const code = $('codeInput').value.trim().toUpperCase();
  if (!code) return setStatus('Type the room code first.');
  try {
    await ensureConnected();
    net.send({ t: 'join', code, car: selectedCar() });
    setStatus('Joining...');
  } catch (e) { setStatus(e.message); }
}

net.onclose = (transient) => {
  if (!G.online || !transient) return;
  setStatus('Connection lost. Reconnecting...');
  const retry = async () => {
    if (!G.online || net.open || !net.session) return;
    try { await net.connect(); setStatus('Reconnected.'); }
    catch { if (G.online) setTimeout(retry, 1500); }
  };
  setTimeout(retry, 250);
};

net.onmessage = (msg) => {
  switch (msg.t) {
    case 'room': return onRoom(msg);
    case 'start': return onStart(msg);
    case 'ai': return onAISnapshot(msg);
    case 'state': return onAuthoritativeState(msg);
    case 'race-complete': G.raceComplete = true; return;
    case 's': return onRemoteState(msg);
    case 'peer-left': return onPeerLeft(msg);
    case 'closed': net.clearSession(); setStatus('The host closed the room.'); return backToMenu();
    case 'err': if (/reconnect session expired/i.test(msg.msg || '')) net.clearSession(); setStatus(msg.msg); return;
    default: return;
  }
};

function onRoom(msg) {
  const first = !G.online;
  if (first) {
    clearRacers();
    G.online = true;
  }
  G.youId = msg.you;
  G.isHost = msg.host;
  G.roomCode = msg.code;
  G.players = msg.players;
  if (msg.token) net.setSession(msg.code, msg.token);

  const ids = new Set(msg.players.map((p) => p.id));
  for (const r of [...G.racers.values()]) if (!ids.has(r.id)) removeRacer(r);

  msg.players.forEach((p, slot) => {
    let r = G.racers.get(p.id);
    if (!r) {
      r = makeRacer(p.id, p.car, slot, p.id === msg.you);
      G.racers.set(p.id, r);
    } else {
      r.slot = slot;
      if (r.carIdx !== p.car) { r.carIdx = p.car; attachMesh(r); }
      if (G.phase === 'menu') placeOnGrid(r);
    }
    if (p.id === msg.you) G.me = r;
  });

  if (G.phase === 'menu') {
    showMenu('lobby');
    renderLobby();
    setStatus(G.players.length >= 2 ? 'Friend connected. Pick your car!' : 'Share the room code with a friend.');
  }
}

function onStart(msg) {
  G.laps = msg.laps;
  const ids = new Set(msg.players.map((p) => p.id));
  for (const r of [...G.racers.values()]) if (!ids.has(r.id)) removeRacer(r);
  msg.players.forEach((p) => {
    let r = G.racers.get(p.id);
    if (!r) {
      r = makeRacer(p.id, p.car, p.slot, p.id === G.youId);
      G.racers.set(p.id, r);
    }
    r.slot = p.slot;
    r.kind = p.kind || (p.id.startsWith('ai-') ? 'ai' : 'human');
    r.isAI = r.kind === 'ai';
    r.aiProfile = r.isAI ? aiProfile(Math.max(0, p.slot - 1)) : null;
    r.spec = CARS[p.car];
    if (r.carIdx !== p.car) { r.carIdx = p.car; attachMesh(r); }
  });
  beginRace(msg.startAt);
}

function onRemoteState(m) {
  const r = G.racers.get(m.id);
  if (!r || r.isMe) return;
  r.target = { x: m.x, z: m.z, th: m.th, vx: m.vx, vz: m.vz, st: m.st, vf: m.vf, vr: m.vr, br: m.br, at: performance.now() };
  r.prog = m.p;
  r.best = m.b || 0;
  if (m.f && !r.finished) { r.finished = true; r.finishTime = m.ft; }
}

function onAISnapshot(msg) {
  for (const snapshot of msg.racers || []) {
    const racer = G.racers.get(snapshot.id);
    if (!racer || !racer.isAI) continue;
    racer.target = {
      x: snapshot.x, z: snapshot.z, th: snapshot.th,
      vx: snapshot.vx, vz: snapshot.vz, st: snapshot.st,
      vf: snapshot.vf, vr: snapshot.vr, br: snapshot.br,
      at: performance.now(),
    };
    racer.prog = snapshot.p;
    racer.best = snapshot.b || 0;
    if (snapshot.f && !racer.finished) {
      racer.finished = true;
      racer.finishTime = snapshot.ft;
    }
  }
}

function onAuthoritativeState(msg) {
  for (const snapshot of msg.racers || []) {
    const racer = G.racers.get(snapshot.id);
    if (!racer) continue;
    racer.prog = snapshot.p;
    racer.best = snapshot.b || 0;
    racer.crossings = Math.max(racer.crossings, Math.floor(Math.max(0, racer.prog) / track.L) + (racer.prog >= 0 ? 1 : 0));
    if (snapshot.f && !racer.finished) {
      racer.finished = true;
      racer.finishTime = snapshot.ft;
    }
    if (racer.isMe) {
      const correction = Math.hypot(racer.st.x - snapshot.x, racer.st.z - snapshot.z);
      if (correction > 0.25) {
        racer.st.x = snapshot.x; racer.st.z = snapshot.z; racer.st.theta = snapshot.th;
        racer.st.vx = snapshot.vx; racer.st.vz = snapshot.vz;
      }
      racer.st.loc = track.locate(racer.st.x, racer.st.z, racer.st.hint);
      continue;
    }
    racer.target = {
      x: snapshot.x, z: snapshot.z, th: snapshot.th,
      vx: snapshot.vx, vz: snapshot.vz, st: snapshot.st,
      vf: snapshot.vf, vr: snapshot.vr, br: snapshot.br, at: performance.now(),
    };
  }
}

function onPeerLeft(msg) {
  const r = G.racers.get(msg.id);
  if (r) removeRacer(r);
  G.bannerText = 'Opponent left the race';
  G.bannerUntil = performance.now() + 6000;
}

function backToMenu() {
  net.close();
  G.phase = 'menu';
  G.online = false;
  G.resultsShown = false;
  ensureSolo();
  showMenu('main');
  Sound.engine(0, 0, false);
}

// ---------------------------------------------------------------- race flow
function beginRace(startAt) {
  G.startAt = startAt;
  G.phase = 'countdown';
  G.lastBeep = -1;
  G.resultsShown = false;
  G.raceComplete = false;
  G.hostNotifiedLobby = false;
  for (const r of G.racers.values()) placeOnGrid(r);
  Input.calibrate();
  showRaceUI();
  Sound.init();
}

function startSolo() {
  Sound.init();
  ensureSolo();
  beginRace(Date.now() + 4500);
}

function raceAgain() {
  if (G.online) {
    if (G.isHost && G.raceComplete) net.send({ t: 'lobby' });
  } else {
    beginRace(Date.now() + 4500);
  }
}

function ranked() {
  return [...G.racers.values()].sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    return b.prog - a.prog;
  });
}

function racerName(r) {
  if (r.isMe) return 'You';
  if (r.isAI) return r.aiProfile?.name || `AI ${r.slot}`;
  return 'Opponent';
}

const fmt = (t) => (t > 0 ? `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(3).padStart(6, '0')}` : '--:--.---');

function updateProgress(r) {
  const loc = r.st.loc;
  if (!loc) return;
  let d = loc.s - r.prevS;
  const L = track.L;
  if (d < -L / 2) d += L;
  else if (d > L / 2) d -= L;
  r.prevS = loc.s;
  r.prog += d;

  const crossings = r.prog >= 0 ? Math.floor(r.prog / L) + 1 : 0;
  if (crossings > r.crossings) {
    const now = serverNow();
    if (r.crossings >= 1) {
      const lapTime = (now - r.lapStart) / 1000;
      if (r.best <= 0 || lapTime < r.best) r.best = lapTime;
    }
    r.lapStart = now;
    r.crossings = crossings;
  }

  if (!r.finished && r.prog >= G.laps * L) {
    r.finished = true;
    r.finishTime = (serverNow() - G.startAt) / 1000;
  }
}

// ---------------------------------------------------------------- per-frame update
let accumulator = 0;
let lastFrame = performance.now();
let camPos = new THREE.Vector3(0, 10, -20);
let orbit = 0;

function update(dt) {
  const now = serverNow();
  const me = G.me;

  if (G.phase === 'countdown' && now >= G.startAt) {
    G.phase = 'racing';
    for (const r of G.racers.values()) r.lapStart = now;
  }

  // Local physics (fixed step). AI racers use the same physics engine as the human.
  if (me && (G.phase === 'countdown' || G.phase === 'racing')) {
    accumulator += Math.min(dt, 0.1);
    while (accumulator >= STEP) {
      accumulator -= STEP;
      const localRacers = [...G.racers.values()].filter((r) => r.isMe || (!G.online && r.isAI));
      const decisionSnapshot = [...G.racers.values()].map((r) => ({
        id: r.id, slot: r.slot, finished: r.finished, prog: r.prog,
        st: { ...r.st, loc: r.st.loc || track.locate(r.st.x, r.st.z, r.st.hint) },
      }));
      const aiInputs = new Map();
      for (const r of localRacers) {
        if (r.isAI && G.phase === 'racing' && !r.finished) {
          aiInputs.set(r.id, aiInput(r, decisionSnapshot, track, STEP));
        }
      }
      for (const r of localRacers) {
        const inp = r.isMe
          ? (G.phase === 'racing' && !r.finished ? Input.get() : NEUTRAL_INPUT)
          : (G.phase === 'racing' && !r.finished ? aiInputs.get(r.id) : NEUTRAL_INPUT);
        const impact = stepCar(r.st, r.spec, inp, STEP, track);
        if (impact > 6 && r.isMe) Sound.thud();
        if (G.phase === 'racing') updateProgress(r);
      }
      for (let i = 0; i < localRacers.length; i++) {
        for (let j = i + 1; j < localRacers.length; j++) {
          const a = localRacers[i], b = localRacers[j];
          const hit = collide(a.st, a.spec, b.st, b.spec);
          collide(b.st, b.spec, a.st, a.spec);
          if (hit > 6 && (a.isMe || b.isMe)) Sound.thud();
        }
      }
      for (const remote of G.racers.values()) {
        if (remote.isMe || !remote.target) continue;
        const hit = collide(me.st, me.spec, remote.st, CARS[remote.carIdx]);
        if (hit > 3) Sound.thud();
      }
      for (const r of localRacers) {
        r.st.loc = track.locate(r.st.x, r.st.z, r.st.hint);
        r.st.hint = r.st.loc.idx;
      }
    }
  }

  // Remote cars: dead-reckon toward the latest packet
  const t = performance.now();
  for (const r of G.racers.values()) {
    if (r.isMe || !r.target) continue;
    const g = r.target;
    const age = Math.min(0.25, (t - g.at) / 1000);
    const tx = g.x + g.vx * age, tz = g.z + g.vz * age;
    const k = 1 - Math.exp(-14 * dt);
    r.st.x += (tx - r.st.x) * k;
    r.st.z += (tz - r.st.z) * k;
    r.st.theta = lerpAngle(r.st.theta, g.th + 0, k);
    r.st.vx = g.vx; r.st.vz = g.vz;
    r.st.steer += (g.st - r.st.steer) * k;
    r.st.vf = g.vf; r.st.vr = g.vr;
    r.st.braking = !!g.br;
  }

  for (const r of G.racers.values()) syncMesh(r, dt);

  // Network send
  if (G.online && me && (G.phase === 'countdown' || G.phase === 'racing') && t - G.lastSend >= SEND_INTERVAL && net.open) {
    G.lastSend = t;
    const s = me.st;
    const r2 = (v) => Math.round(v * 100) / 100;
    net.send({
      t: 's', x: r2(s.x), z: r2(s.z), th: r2(s.theta), vx: r2(s.vx), vz: r2(s.vz), st: r2(s.steer),
      vf: r2(s.vf), vr: r2(s.vr), br: s.braking ? 1 : 0, p: r2(me.prog), b: r2(me.best),
      f: me.finished ? 1 : 0, ft: r2(me.finishTime),
    });
  }

  updateCamera(dt);
  updateHud(now);
  updateAudio();
}

function updateCamera(dt) {
  const me = G.me;
  if (!me) return;

  if (G.phase === 'menu') {
    orbit += dt * 0.35;
    // Orbit around the cars on the grid.
    let cx = 0, cz = 0, n = 0;
    for (const r of G.racers.values()) { cx += r.st.x; cz += r.st.z; n++; }
    cx /= n; cz /= n;
    const rad = 9 + n * 2;
    const target = new THREE.Vector3(cx + Math.sin(orbit) * rad, 3.2, cz + Math.cos(orbit) * rad);
    camPos.lerp(target, 1 - Math.exp(-3 * dt));
    camera.position.copy(camPos);
    camera.lookAt(cx, 1.0, cz);
    camera.fov = 52;
    // On wide screens push the scene to the right so the cars sit beside the menu column.
    const w = window.innerWidth, h = window.innerHeight;
    if (w >= 900) camera.setViewOffset(w, h, -w * 0.27, 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    placeSun(cx, cz);
    return;
  }

  if (camera.view && camera.view.enabled) { camera.clearViewOffset(); camera.updateProjectionMatrix(); }
  const st = me.st;
  const speed = Math.hypot(st.vx, st.vz);
  const vmax = CARS[me.carIdx].top / 3.6;
  const sn = Math.min(1, speed / vmax);
  let target = st.theta;
  if (speed > 6) target = lerpAngle(st.theta, Math.atan2(st.vx, st.vz), 0.5);
  me.camHeading = lerpAngle(me.camHeading, target, 1 - Math.exp(-4 * dt));
  const fx = Math.sin(me.camHeading), fz = Math.cos(me.camHeading);
  const dist = 7.6 + sn * 1.8;
  const desired = new THREE.Vector3(st.x - fx * dist, 3.0 + sn * 0.6, st.z - fz * dist);
  camPos.lerp(desired, 1 - Math.exp(-9 * dt));
  camera.position.copy(camPos);
  camera.lookAt(st.x + fx * 5, 1.2, st.z + fz * 5);
  const fov = 62 + 20 * sn * sn;
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * (1 - Math.exp(-4 * dt)); camera.updateProjectionMatrix(); }
  placeSun(st.x, st.z);
}

function placeSun(x, z) {
  sun.target.position.set(x, 0, z);
  sun.position.set(x + 60, 90, z + 40);
}

let lastHudText = '';
function updateHud(now) {
  if ($('hud').hidden) return;
  const me = G.me;
  if (!me) return;
  const L = track.L;

  // Countdown
  const remain = G.startAt - now;
  const cd = $('countdown');
  if (G.phase === 'countdown') {
    const n = Math.ceil(remain / 1000);
    cd.textContent = n > 0 ? String(n) : 'GO!';
    if (n !== G.lastBeep) { G.lastBeep = n; Sound.beep(n > 0 ? 520 : 880, 0.18); }
  } else if (G.phase === 'racing' && -remain < 900) {
    cd.textContent = 'GO!';
  } else cd.textContent = '';

  const lap = Math.max(1, Math.min(G.laps, me.crossings));
  const order = ranked();
  const pos = order.indexOf(me) + 1;
  const time = me.finished ? me.finishTime : (G.phase === 'racing' ? (now - G.startAt) / 1000 : 0);
  const speed = Math.round(Math.hypot(me.st.vx, me.st.vz) * 3.6);
  const banner = performance.now() < G.bannerUntil ? G.bannerText : '';

  const txt = `${lap}|${pos}|${order.length}|${fmt(time)}|${fmt(me.best)}|${speed}|${banner}`;
  if (txt !== lastHudText) {
    lastHudText = txt;
    $('hudLap').textContent = `LAP ${lap}/${G.laps}`;
    $('hudPos').innerHTML = order.length > 1 ? `P${pos}<small>/${order.length}</small>` : '';
    $('hudTime').textContent = fmt(time);
    $('hudBest').textContent = me.best > 0 ? 'BEST ' + fmt(me.best) : '';
    $('hudSpeed').textContent = speed;
    $('hudBanner').textContent = banner;
  }

  // Results
  if (me.finished && !G.resultsShown) {
    G.resultsShown = true;
    $('results').hidden = false;
    $('touch').hidden = true;
  }
  if (G.resultsShown) {
    const rows = order.map((r, i) => {
      const who = racerName(r);
      const val = r.finished ? fmt(r.finishTime) : `${Math.min(99, Math.max(0, Math.round((r.prog / (G.laps * L)) * 100)))}%`;
      return `<div class="rr"><span>${i + 1}. ${who} <small class="muted">${CARS[r.carIdx].name}</small></span><b>${val}</b></div>`;
    });
    const html = rows.join('');
    if ($('resultRows').dataset.h !== html) { $('resultRows').dataset.h = html; $('resultRows').innerHTML = html; }
    const canRestart = !G.online || (G.isHost && G.raceComplete);
    $('btnAgain').hidden = !canRestart;
    $('resultWait').hidden = canRestart;
  }
}

function updateAudio() {
  const me = G.me;
  if (!me || G.phase === 'menu') { Sound.engine(0, 0, false); return; }
  const speed = Math.hypot(me.st.vx, me.st.vz);
  const ratio = Math.min(1, speed / (CARS[me.carIdx].top / 3.6));
  const thr = G.phase === 'racing' && !me.finished ? Input.get().throttle : 0;
  Sound.engine(ratio, thr, true);
}

function render() { renderer.render(scene, camera); }

function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (t - lastFrame) / 1000);
  lastFrame = t;
  update(dt);
  render();
}

// ---------------------------------------------------------------- wiring
Input.init();

$('btnCreate').onclick = createRoom;
$('btnJoin').onclick = joinRoom;
$('btnSolo').onclick = startSolo;
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
$('codeInput').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('btnStart').onclick = () => { Sound.init(); net.send({ t: 'start' }); };
$('btnLeave').onclick = () => { setStatus('Left the room.'); backToMenu(); };
$('btnCopyCode').onclick = async () => {
  try { await navigator.clipboard.writeText(G.roomCode); setStatus('Room code copied!'); }
  catch { setStatus(G.roomCode); }
};
$('prevCar').onclick = () => changeCar(-1);
$('nextCar').onclick = () => changeCar(1);
$('btnAgain').onclick = raceAgain;
$('btnMenu').onclick = () => backToMenu();
$('btnPause').onclick = () => backToMenu();
$('btnReset').onclick = () => {
  const me = G.me;
  if (!me || !me.st.loc) return;
  const loc = me.st.loc;
  const i = loc.idx;
  me.st.x = track.C[i].x; me.st.z = track.C[i].z;
  me.st.theta = Math.atan2(track.T[i].x, track.T[i].z);
  me.st.vx = me.st.vz = 0; me.st.hint = -1;
};
$('btnFull').onclick = () => {
  const el = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen();
  else if (el.requestFullscreen) el.requestFullscreen().then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {});
};

$('optSound').onchange = (e) => { Sound.init(); Sound.setMuted(!e.target.checked); };
$('optAutogas').onchange = (e) => { Input.settings.autogas = e.target.checked; };
$('optInvert').onchange = (e) => { Input.settings.invert = e.target.checked; };
$('optTilt').onchange = async (e) => {
  if (e.target.checked) {
    const ok = await Input.enableTilt();
    if (!ok) { e.target.checked = false; setStatus('Tilt permission was denied.'); return; }
    Input.calibrate();
  }
  Input.settings.tilt = e.target.checked;
};

if (matchMedia('(pointer: coarse)').matches) $('optAutogas').checked = Input.settings.autogas = false;

// Unlock audio on the first touch/click anywhere.
window.addEventListener('pointerdown', () => Sound.init(), { once: true });

// Invite link: ?room=ABCDE pre-fills the code.
const roomParam = new URLSearchParams(location.search).get('room');
if (roomParam) { $('codeInput').value = roomParam.toUpperCase().slice(0, 6); setStatus('Invite found. Pick a car and tap Join.'); }

refreshGarage();
ensureSolo();
showMenu('main');
requestAnimationFrame(frame);

// Handy for debugging in the console.
window.__game = { G, track };
