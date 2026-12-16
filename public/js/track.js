import * as THREE from 'three';

export const HALF = 9;     // half road width (m)
export const CURB = 1.3;   // curb strip width (m)

/** Pure track data + queries (no rendering). Usable in Node for tests. */
export function createTrackData() {
  const N = 480;
  const C = [], T = [], R = [], len = [], cum = [0];

  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const k = 1 + 0.10 * Math.sin(3 * t) + 0.045 * Math.cos(5 * t + 1);
    C.push({ x: Math.cos(t) * 175 * k, z: Math.sin(t) * 110 * k });
  }
  for (let i = 0; i < N; i++) {
    const p = C[(i - 1 + N) % N], n = C[(i + 1) % N];
    const tx = n.x - p.x, tz = n.z - p.z;
    const l = Math.hypot(tx, tz);
    T.push({ x: tx / l, z: tz / l });
    R.push({ x: -tz / l, z: tx / l }); // right-hand side (heading f -> right = (-fz, fx))
  }
  for (let i = 0; i < N; i++) {
    const a = C[i], b = C[(i + 1) % N];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    len.push(l);
    cum.push(cum[i] + l);
  }
  const L = cum[N];

  function locate(x, z, hint) {
    let best = Infinity, bi = 0, bt = 0, bpx = 0, bpz = 0;
    const test = (i) => {
      const a = C[i], b = C[(i + 1) % N];
      const abx = b.x - a.x, abz = b.z - a.z;
      let t = ((x - a.x) * abx + (z - a.z) * abz) / (len[i] * len[i]);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = a.x + abx * t, pz = a.z + abz * t;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < best) { best = d2; bi = i; bt = t; bpx = px; bpz = pz; }
    };
    if (hint == null || hint < 0) {
      for (let i = 0; i < N; i++) test(i);
    } else {
      for (let k = -25; k <= 25; k++) test((hint + k + N) % N);
      if (best > 900) { best = Infinity; for (let i = 0; i < N; i++) test(i); }
    }
    const r = R[bi];
    return { idx: bi, t: bt, s: cum[bi] + bt * len[bi], d: (x - bpx) * r.x + (z - bpz) * r.z, rx: r.x, rz: r.z };
  }

  /** Starting grid pose: ~26 m behind the start line, two slots side by side. */
  function gridPose(slot) {
    const target = L - 26 - Math.floor(slot / 2) * 9;
    let idx = 0;
    while (idx < N - 1 && cum[idx + 1] < target) idx++;
    const side = slot % 2 === 0 ? -4.2 : 4.2;
    return {
      x: C[idx].x + R[idx].x * side,
      z: C[idx].z + R[idx].z * side,
      theta: Math.atan2(T[idx].x, T[idx].z),
      s: cum[idx],
    };
  }

  return { N, C, T, R, len, cum, L, locate, gridPose };
}

// ---------------------------------------------------------------------- visuals

function canvasTexture(w, h, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) { tex.wrapS = tex.wrapT = THREE.RepeatWrapping; }
  return tex;
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildTrackVisuals(track, scene) {
  const { N, C, R, T, cum, L } = track;

  function ribbon(offA, offB, y, uvScale, colorFn) {
    const pos = [], uv = [], col = [], idx = [];
    for (let i = 0; i <= N; i++) {
      const k = i % N;
      pos.push(C[k].x + R[k].x * offA, y, C[k].z + R[k].z * offA);
      pos.push(C[k].x + R[k].x * offB, y, C[k].z + R[k].z * offB);
      const v = (i === N ? L : cum[k]) / uvScale;
      uv.push(0, v, 1, v);
      if (colorFn) { const c = colorFn(i); col.push(c.r, c.g, c.b, c.r, c.g, c.b); }
    }
    for (let i = 0; i < N; i++) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (colorFn) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  function wall(off, height, colorFn) {
    const pos = [], col = [], idx = [];
    for (let i = 0; i <= N; i++) {
      const k = i % N;
      const x = C[k].x + R[k].x * off, z = C[k].z + R[k].z * off;
      pos.push(x, 0, z, x, height, z);
      const c = colorFn(i);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    for (let i = 0; i < N; i++) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  // Ground
  const grassTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#3c7a3a'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 2500; i++) {
      g.fillStyle = `rgba(${40 + Math.random() * 40},${100 + Math.random() * 60},${40 + Math.random() * 30},0.5)`;
      g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
  }, true);
  grassTex.repeat.set(120, 120);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000),
    new THREE.MeshStandardMaterial({ map: grassTex, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  scene.add(ground);

  // Road
  const roadTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#34343a'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 3500; i++) {
      const v = 40 + Math.random() * 40;
      g.fillStyle = `rgba(${v},${v},${v + 4},0.5)`;
      g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    g.fillStyle = '#e8e8e8';
    g.fillRect(w * 0.025, 0, 5, h);        // edge lines
    g.fillRect(w * 0.975 - 5, 0, 5, h);
    g.fillStyle = '#f2c230';
    g.fillRect(w * 0.5 - 3, 0, 6, h * 0.5); // dashed centre
  }, true);
  const road = new THREE.Mesh(ribbon(-HALF, HALF, 0.02, 16),
    new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.85, side: THREE.DoubleSide }));
  road.receiveShadow = true;
  scene.add(road);

  // Curbs + barriers (red / white)
  const red = new THREE.Color(0xd62828), white = new THREE.Color(0xf1f1f1);
  const alt = (i) => (Math.floor(i / 3) % 2 === 0 ? red : white);
  const curbMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  scene.add(new THREE.Mesh(ribbon(HALF, HALF + CURB, 0.03, 16, alt), curbMat));
  scene.add(new THREE.Mesh(ribbon(-HALF - CURB, -HALF, 0.03, 16, alt), curbMat));
  const barrierMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const alt2 = (i) => (Math.floor(i / 6) % 2 === 0 ? red : white);
  scene.add(new THREE.Mesh(wall(HALF + CURB, 1.1, alt2), barrierMat));
  scene.add(new THREE.Mesh(wall(-HALF - CURB, 1.1, alt2), barrierMat));

  // Start line + gantry
  const g0 = { x: C[0].x, z: C[0].z, th: Math.atan2(T[0].x, T[0].z) };
  const checker = canvasTexture(128, 32, (g, w, h) => {
    const s = 16;
    for (let y = 0; y < h / s; y++) for (let x = 0; x < w / s; x++) {
      g.fillStyle = (x + y) % 2 ? '#111' : '#fff';
      g.fillRect(x * s, y * s, s, s);
    }
  }, false);
  const line = new THREE.Mesh(new THREE.PlaneGeometry(HALF * 2, 2.4).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: checker }));
  line.position.set(g0.x, 0.05, g0.z);
  line.rotation.y = g0.th;
  scene.add(line);

  const gantry = new THREE.Group();
  const postMat = new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.5 });
  const span = HALF + CURB + 0.6;
  for (const s of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 8, 10), postMat);
    p.position.set(s * span, 4, 0);
    p.castShadow = true;
    gantry.add(p);
  }
  const bannerTex = canvasTexture(512, 64, (g, w, h) => {
    g.fillStyle = '#d62828'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.font = 'bold 44px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('START / FINISH', w / 2, h / 2 + 2);
  }, false);
  const banner = new THREE.Mesh(new THREE.BoxGeometry(span * 2, 1.6, 0.4),
    [postMat, postMat, postMat, postMat, new THREE.MeshBasicMaterial({ map: bannerTex }), new THREE.MeshBasicMaterial({ map: bannerTex })]);
  banner.position.set(0, 7.4, 0);
  gantry.add(banner);
  gantry.position.set(g0.x, 0, g0.z);
  gantry.rotation.y = g0.th;
  scene.add(gantry);

  // Trees (instanced), kept away from the track
  const rand = mulberry32(1337);
  const treeCount = 420;
  const trunkGeo = new THREE.CylinderGeometry(0.35, 0.5, 3, 6);
  const leafGeo = new THREE.ConeGeometry(2.4, 6, 8);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: 0x5b3a1e }), treeCount);
  const leaves = new THREE.InstancedMesh(leafGeo, new THREE.MeshLambertMaterial({ color: 0x1f6b2d }), treeCount);
  const m = new THREE.Matrix4();
  let placed = 0, tries = 0;
  while (placed < treeCount && tries < 20000) {
    tries++;
    const x = (rand() - 0.5) * 700, z = (rand() - 0.5) * 520;
    let min = Infinity;
    for (let i = 0; i < N; i += 4) {
      const d = (C[i].x - x) ** 2 + (C[i].z - z) ** 2;
      if (d < min) min = d;
    }
    if (Math.sqrt(min) < HALF + CURB + 9) continue;
    const s = 0.8 + rand() * 0.9;
    m.makeScale(s, s, s).setPosition(x, 1.5 * s, z);
    trunks.setMatrixAt(placed, m);
    m.makeScale(s, s, s).setPosition(x, 5.5 * s, z);
    leaves.setMatrixAt(placed, m);
    placed++;
  }
  trunks.count = leaves.count = placed;
  leaves.castShadow = true;
  scene.add(trunks, leaves);
}
