import * as THREE from 'three';

/**
 * Eight original cars in popular body styles.
 * (Real brands/models are trademarked; swap in licensed models later if you get the rights.)
 * top: km/h, accel: m/s^2, grip: lateral grip, steer: rad/s at low speed, mass: kg
 * body/cabin: [width, height, length] in metres
 */
export const CARS = [
  { id: 'stealth_pickup', name: 'Stealth Pickup', tagline: 'Angular steel pickup. Heavy, unstoppable.',
    color: 0xb9bdc6, top: 195, accel: 11, grip: 6.5, steer: 1.7, mass: 2300,
    body: [2.1, 0.75, 5.0], cabin: [1.9, 0.7, 2.6], cabinZ: 0.4, cabinTilt: -8, wheelR: 0.46, bed: true },
  { id: 'executive_sedan', name: 'Executive Sedan', tagline: 'Smooth luxury. Stable at speed.',
    color: 0x101015, top: 245, accel: 13, grip: 7.5, steer: 2.0, mass: 1750,
    body: [1.9, 0.55, 4.9], cabin: [1.6, 0.5, 2.5], cabinZ: -0.2, wheelR: 0.36 },
  { id: 'sport_coupe', name: 'Sport Coupe', tagline: 'Balanced two-door with a wing.',
    color: 0xf2cc1a, top: 268, accel: 15.5, grip: 8.5, steer: 2.1, mass: 1400,
    body: [1.85, 0.45, 4.4], cabin: [1.5, 0.4, 1.9], cabinZ: -0.3, cabinTilt: 4, wheelR: 0.35, wing: true },
  { id: 'city_hatch', name: 'City Hatch', tagline: 'Light and nimble. Wins the corners.',
    color: 0x1a59e6, top: 215, accel: 12, grip: 9.5, steer: 2.4, mass: 1150,
    body: [1.75, 0.5, 3.9], cabin: [1.55, 0.55, 2.0], cabinZ: -0.5, wheelR: 0.33 },
  { id: 'trail_suv', name: 'Trail SUV', tagline: 'Tall, tough, forgiving.',
    color: 0x26803f, top: 205, accel: 11.5, grip: 6.8, steer: 1.8, mass: 2000,
    body: [2.0, 0.75, 4.5], cabin: [1.9, 0.7, 3.0], cabinZ: -0.4, wheelR: 0.45 },
  { id: 'apex_supercar', name: 'Apex Supercar', tagline: 'Fastest in the game. Needs a steady hand.',
    color: 0xff7310, top: 325, accel: 19, grip: 10, steer: 2.0, mass: 1350,
    body: [2.0, 0.4, 4.5], cabin: [1.5, 0.35, 1.6], cabinZ: -0.2, cabinTilt: 6, wheelR: 0.36, wing: true },
  { id: 'thunder_muscle', name: 'Thunder Muscle', tagline: 'Brutal acceleration, loose rear end.',
    color: 0xb30d0d, top: 255, accel: 18, grip: 6.2, steer: 1.9, mass: 1750,
    body: [1.95, 0.55, 4.8], cabin: [1.6, 0.5, 2.0], cabinZ: -0.5, wheelR: 0.38 },
  { id: 'rally_wagon', name: 'Rally Wagon', tagline: 'Grippy all-rounder. Great for beginners.',
    color: 0xebebf5, top: 232, accel: 14, grip: 10.5, steer: 2.3, mass: 1300,
    body: [1.8, 0.55, 4.2], cabin: [1.65, 0.55, 2.6], cabinZ: -0.4, wheelR: 0.34, wing: true },
];

const clamp01 = (x) => Math.max(0, Math.min(1, x));

export function ratings(c) {
  return {
    speed: clamp01((c.top - 180) / 150),
    accel: clamp01((c.accel - 9) / 11),
    handling: clamp01(((c.grip - 6) / 4.5) * 0.6 + ((c.steer - 1.6) / 0.9) * 0.4),
  };
}

function box(w, h, l, material, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), material);
  m.position.set(x, y, z);
  return m;
}

/** Builds a car model facing +Z. userData: { front: [pivots], spinners: [meshes], tailMat, wheelR } */
export function buildCar(spec) {
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: spec.color, roughness: 0.35, metalness: 0.12 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x0e0e12, roughness: 0.6, metalness: 0.2 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x24344a, roughness: 0.15, metalness: 0.35 });
  const head = new THREE.MeshStandardMaterial({ color: 0xffffee, emissive: 0xffffcc, emissiveIntensity: 0.9 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff0000, emissiveIntensity: 0.25 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xbfc4cc, roughness: 0.35, metalness: 0.4 });

  const [bw, bh, bl] = spec.body;
  const [cw, ch, cl] = spec.cabin;
  const r = spec.wheelR;
  const bodyY = r + bh * 0.35;
  const topY = bodyY + bh / 2;

  g.add(box(bw, bh, bl, paint, 0, bodyY, 0));

  const cabin = box(cw, ch, cl, glass, 0, topY + ch / 2 - 0.03, spec.cabinZ);
  cabin.rotation.x = THREE.MathUtils.degToRad(spec.cabinTilt || 0);
  g.add(cabin);

  // Bumpers
  g.add(box(bw * 1.02, bh * 0.35, 0.25, dark, 0, bodyY - bh * 0.3, bl / 2));
  g.add(box(bw * 1.02, bh * 0.35, 0.25, dark, 0, bodyY - bh * 0.3, -bl / 2));

  if (spec.bed) g.add(box(bw * 0.95, 0.1, 1.7, dark, 0, topY + 0.04, -bl / 2 + 0.9));

  if (spec.wing) {
    const zr = -bl / 2 + 0.25;
    g.add(box(bw * 0.9, 0.06, 0.4, dark, 0, topY + 0.34, zr));
    g.add(box(0.06, 0.3, 0.1, dark, -bw * 0.3, topY + 0.17, zr));
    g.add(box(0.06, 0.3, 0.1, dark, bw * 0.3, topY + 0.17, zr));
  }

  const lightY = bodyY + bh * 0.1;
  for (const sx of [-1, 1]) {
    g.add(box(0.34, 0.12, 0.06, head, sx * bw * 0.33, lightY, bl / 2 + 0.02));
    g.add(box(0.34, 0.12, 0.06, tail, sx * bw * 0.33, lightY, -bl / 2 - 0.02));
  }

  // Wheels
  const front = [];
  const spinners = [];
  const wx = bw / 2 - 0.05;
  const wz = bl / 2 - 0.85;
  const tireGeo = new THREE.CylinderGeometry(r, r, 0.28, 20);
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(r * 0.6, r * 0.6, 0.3, 10);
  rimGeo.rotateZ(Math.PI / 2);

  for (const [sx, sz, isFront] of [[-1, 1, true], [1, 1, true], [-1, -1, false], [1, -1, false]]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * wx, r, sz * wz);
    const spin = new THREE.Group();
    spin.add(new THREE.Mesh(tireGeo, dark));
    spin.add(new THREE.Mesh(rimGeo, rimMat));
    // spoke mark so rotation is visible
    spin.add(box(0.31, r * 1.1, 0.06, dark, 0, 0, 0));
    pivot.add(spin);
    g.add(pivot);
    spinners.push(spin);
    if (isFront) front.push(pivot);
  }

  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
  g.userData = { front, spinners, tailMat: tail, wheelR: r };
  return g;
}
