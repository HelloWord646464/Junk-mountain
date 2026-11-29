import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// First-person tools held in gloved hands. Drawn in their own pass on top of
// the world so they never clip into the heap, with lighting copied from the
// world (sun, moon, sky, head torch) and a cheap sun-shadow test.

// Where to hold each tool. Values along the tool are in the model's normalized
// units (longest side = 1, measured from the centre). `len` is the real length in metres.
const TOOLS = {
  rusted_spade_01: { len: 1.05, head: -1, style: 'stab', roll: 1.57, grips: [
    { y: 0.40, cx: 0, cz: -0.006, r: 0.016, hand: 'R', flip: false },
    { y: 0.02, cx: 0, cz: -0.006, r: 0.016, hand: 'L', flip: false }] },
  picke_dirty_01: { len: 0.95, head: 1, style: 'swing', roll: 0, grips: [
    { y: -0.42, cx: -0.01, cz: -0.015, r: 0.024, hand: 'R', flip: true },
    { y: -0.20, cx: -0.01, cz: -0.01, r: 0.026, hand: 'L', flip: true }] },
  sledgehammer_01: { len: 0.95, head: 1, style: 'swing', roll: 0, grips: [
    { y: -0.42, cx: 0, cz: 0, r: 0.022, hand: 'R', flip: true },
    { y: -0.16, cx: 0, cz: 0, r: 0.021, hand: 'L', flip: true }] },
  crowbar_01: { len: 0.75, head: 1, style: 'pry', roll: 0.0, grips: [
    { y: -0.26, cx: 0, cz: -0.055, r: 0.019, hand: 'R', flip: true },
    { y: 0.05, cx: 0, cz: -0.055, r: 0.019, hand: 'L', flip: true }] },
  // the detector's shaft runs diagonally in the model, and its coil lies flat in the model's XZ plane
  metal_detector: { len: 1.0, head: -1, style: 'scan', roll: 0, axis: [0, -0.57, 0.53], upLocal: [0, 1, 0], grips: [
    { y: 0.12, cx: 0.015, cz: -0.2, r: 0.02, hand: 'R', flip: false }] },
};

// Base poses in camera space: where the rear hand sits, and which way the tool head points.
const POSES = {
  stab:  { pos: [0.25, -0.2, -0.5], dir: [-0.32, -0.26, -1] },
  swing: { pos: [0.3, -0.3, -0.5], dir: [-0.35, 0.5, -0.85], elbows: [[0.42, -0.62, 0.0], [0.18, -0.7, -0.15]] },
  pry:   { pos: [0.25, -0.23, -0.48], dir: [-0.3, 0.15, -1] },
  scan:  { pos: [0.32, -0.3, -0.55], dir: [-0.12, -0.6, -0.85] },
};

// Animation keyframes: position offset (m) and rotation (rad, around camera axes).
const KEYS = {
  stab:  { wind: { p: [0.02, 0.05, 0.14], r: [0.32, -0.05, 0.08] }, hit: { p: [-0.03, -0.08, -0.24], r: [-0.18, 0.05, 0] }, lift: { p: [0, 0.07, -0.08], r: [0.55, 0, -0.05] } },
  swing: { wind: { p: [0.04, 0.12, 0.03], r: [0.7, 0.1, 0.1] }, hit: { p: [-0.02, -0.1, -0.16], r: [-1.05, 0, -0.05] }, lift: { p: [0, -0.03, -0.05], r: [-0.4, 0, 0] } },
  pry:   { wind: { p: [0, 0.02, 0.1], r: [0.12, 0, 0.05] }, hit: { p: [-0.02, -0.04, -0.22], r: [-0.12, 0, 0] }, lift: { p: [0, 0.05, -0.14], r: [0.6, 0, 0] } },
  scan:  { wind: { p: [0, 0, 0], r: [0, 0, 0] }, hit: { p: [0, 0, 0], r: [0, 0, 0] }, lift: { p: [0, 0, 0], r: [0, 0, 0] } },
};

const V = (a) => new THREE.Vector3(...a);
const ease = t => t * t * (3 - 2 * t);
const easeIn = t => t * t * t;

// ---------- glove builder ----------
function capsuleBetween(a, b, r) {
  const d = new THREE.Vector3().subVectors(b, a), len = d.length();
  const g = new THREE.CapsuleGeometry(r, Math.max(0.0001, len), 6, 14);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}
function sphereAt(p, r) { const g = new THREE.SphereGeometry(r, 14, 10); g.translate(p.x, p.y, p.z); return g; }
const idx = g => g.index ? g.toNonIndexed() : g; // merge needs them all non-indexed

// Cheap baked ambient occlusion: darken vertices that sit close to another
// part of the glove (the gaps between fingers) or press against the handle.
function bakeOcclusion(parts, rodR) {
  const cell = 0.006, grid = new Map(), key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  parts.forEach(g => { const p = g.attributes.position; for (let i = 0; i < p.count; i += 3) { const k = key(p.getX(i), p.getY(i), p.getZ(i)); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push([p.getX(i), p.getY(i), p.getZ(i), g.userData.id]); } });
  for (const g of parts) {
    const p = g.attributes.position, n = g.attributes.normal, col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      // sample a little way out along the normal: if other parts are there, this spot is shaded
      const sx = x + n.getX(i) * 0.005, sy = y + n.getY(i) * 0.005, sz = z + n.getZ(i) * 0.005;
      let occ = 0;
      const cx = Math.floor(sx / cell), cy = Math.floor(sy / cell), cz = Math.floor(sz / cell);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const list = grid.get(`${cx + a},${cy + b},${cz + c}`); if (!list) continue;
        for (const q of list) if (q[3] !== g.userData.id) { const d = Math.hypot(q[0] - sx, q[1] - sy, q[2] - sz); if (d < 0.008) occ += (0.008 - d) / 0.008; }
      }
      const toRod = Math.hypot(x, z) - rodR;
      if (toRod < 0.008) occ += (0.008 - toRod) / 0.008 * 2;
      const shade = 1 - Math.min(0.62, occ * 0.09);
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = shade;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }
}

// Right hand gripping a rod that runs along local Y through the origin.
// The forearm leaves toward local -X; the palm presses on the -Z side of the rod.
export function buildGloveGeometry(rodR) {
  const rf = 0.0118;                      // padded glove finger radius
  const R = rodR + rf * 0.92;             // finger centre-line radius around the rod
  const deg = Math.PI / 180;
  const at = (theta, y, rad = R) => new THREE.Vector3(Math.cos(theta) * rad, y, Math.sin(theta) * rad);
  const leather = [], tips = [];
  const fingers = [
    { y: 0.036, start: -38, segs: [95, 62, 50], r: [1.0, 0.95, 0.9] },   // index
    { y: 0.012, start: -32, segs: [100, 66, 52], r: [1.03, 0.97, 0.92] }, // middle
    { y: -0.012, start: -30, segs: [96, 64, 50], r: [1.0, 0.95, 0.9] },  // ring
    { y: -0.035, start: -22, segs: [88, 58, 44], r: [0.86, 0.82, 0.78] },// little
  ];
  for (const f of fingers) {
    let th = f.start * deg;
    let p = at(th, f.y);
    leather.push(sphereAt(p, rf * f.r[0] * 1.08)); // knuckle
    f.segs.forEach((s, i) => {
      const th2 = th + s * deg;
      // a slight spiral and inward squeeze make the curl read as a real grip
      const q = at(th2, f.y - (i + 1) * 0.0012, R - (i === 2 ? 0.0012 : 0));
      const r = rf * f.r[i];
      (i === 2 ? tips : leather).push(capsuleBetween(p, q, r));
      if (i < 2) leather.push(sphereAt(q, r * 1.02));
      p = q; th = th2;
    });
  }
  // back of the hand / palm: a padded slab outside the knuckles, running back to the wrist
  // back of the hand: a flattened ellipsoid so it reads as padded leather, not a box
  const palm = new THREE.SphereGeometry(1, 28, 20);
  palm.scale(0.052, 0.054, 0.02); palm.translate(-0.03, 0.0, -(rodR + 0.019));
  leather.push(palm);
  const wristPad = new THREE.SphereGeometry(1, 20, 14);
  wristPad.scale(0.036, 0.044, 0.024); wristPad.translate(-0.066, 0, -(rodR + 0.016));
  leather.push(wristPad);
  // darker leather knuckle strap across the back of the hand
  tips.push(capsuleBetween(new THREE.Vector3(0.006, 0.043, -(rodR + 0.024)), new THREE.Vector3(0.01, -0.041, -(rodR + 0.022)), 0.0128));
  // heel of the hand
  leather.push(capsuleBetween(new THREE.Vector3(-0.062, 0.03, -(rodR + 0.015)), new THREE.Vector3(-0.062, -0.035, -(rodR + 0.015)), 0.017));
  // thumb: from the base of the palm, wrapping over the top of the index finger
  const tb = new THREE.Vector3(-0.05, 0.03, -(rodR + 0.03));
  const t1 = new THREE.Vector3(-0.03, 0.05, -(rodR + 0.022));
  const t2 = at(232 * deg, 0.054, R + 0.006);
  const t3 = at(180 * deg, 0.052, R + 0.01);
  const t4 = at(138 * deg, 0.05, R + 0.012);
  leather.push(capsuleBetween(tb, t1, 0.016), sphereAt(t1, 0.0145), capsuleBetween(t1, t2, 0.0135), sphereAt(t2, 0.013), capsuleBetween(t2, t3, 0.0128));
  tips.push(capsuleBetween(t3, t4, 0.0122));
  // cuff: canvas gauntlet around the wrist
  const cuff = new THREE.CylinderGeometry(0.047, 0.043, 0.07, 22, 1, true);
  cuff.rotateZ(Math.PI / 2); cuff.scale(1, 1, 0.82); cuff.translate(-0.1, 0, -(rodR + 0.018));
  const band = new THREE.TorusGeometry(0.044, 0.0045, 6, 22);
  band.rotateY(Math.PI / 2); band.scale(1, 1, 0.82); band.translate(-0.068, 0, -(rodR + 0.018));
  leather.push(band);
  const parts = [...leather.map(g => [g, 0]), ...tips.map(g => [g, 1])].map(([g, m], id) => { const n = idx(g); n.userData = { id, m }; return n; });
  bakeOcclusion(parts, rodR);
  return {
    leather: mergeGeometries(parts.filter(g => g.userData.m === 0)),
    tips: mergeGeometries(parts.filter(g => g.userData.m === 1)),
    cuff,
    wrist: new THREE.Vector3(-0.13, 0, -(rodR + 0.018)),
  };
}

// Jacket sleeve: a tapered tube with soft folds, length 1 along +Y (scaled per frame).
function sleeveGeometry() {
  const g = new THREE.CylinderGeometry(0.064, 0.054, 1, 28, 24, true);
  g.translate(0, 0.5, 0);
  const p = g.attributes.position, col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), a = Math.atan2(z, x);
    const fold = 1 + 0.07 * Math.sin(y * 38 + Math.sin(a * 2) * 2.5) * (0.5 + 0.5 * Math.sin(a * 3 + y * 9)) + 0.03 * Math.sin(a * 5 + y * 21);
    p.setX(i, x * fold); p.setZ(i, z * fold);
    const shade = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(y * 38 + Math.sin(a * 2) * 2.5));
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = shade;
  }
  g.translate(0, -0.5, 0);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

export class Viewmodel {
  constructor(game) {
    this.game = game;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.01, 10);
    this.scene.add(this.camera);
    // lights mirroring the world
    this.sun = new THREE.DirectionalLight(0xffffff, 1); this.scene.add(this.sun, this.sun.target);
    this.moon = new THREE.DirectionalLight(0x9fb4ff, 0); this.scene.add(this.moon, this.moon.target);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.4); this.scene.add(this.hemi);
    this.torch = new THREE.SpotLight(0xfff0d6, 0, 6, 0.8, 0.7, 1.5);
    this.torch.position.set(0.15, 0.1, 0.1); this.torch.target.position.set(0, -0.3, -2);
    this.camera.add(this.torch, this.torch.target);
    this.fill = new THREE.PointLight(0xff9a4a, 0, 3, 2); this.camera.add(this.fill); this.fill.position.set(0, 0, -0.5);
    this.root = new THREE.Group(); this.camera.add(this.root);
    this.sunVis = 1;
    this.pose = { p: new THREE.Vector3(), r: new THREE.Euler() };
    this.cur = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
    this.recover = 1; this.lag = new THREE.Vector2(); this.sweep = 0; this.t = 0;
    this.lastImpact = 0;
    this._mats();
    this.gloveCache = {};
  }

  _mats() {
    const A = this.game.assets;
    // pale cowhide work gloves, with darker worn fingertips
    this.leather = A.pbr('leather_white', { repeat: [3, 3], metalness: 0, color: 0xe2bf88, normalScale: 1.6 });
    this.tipMat = A.pbr('leather_white', { repeat: [3, 3], metalness: 0, color: 0xa4815a, normalScale: 1.9 });
    this.leather.vertexColors = this.tipMat.vertexColors = true;
    this.cuffMat = A.pbr('cotton_jersey', { repeat: [2, 1], metalness: 0, color: 0x4f5b6a, normalScale: 2 });
    this.cuffMat.side = THREE.DoubleSide;
    this.sleeveMat = A.pbr('cotton_jersey', { repeat: [3, 2], metalness: 0, color: 0x6f5233, normalScale: 2.5 });
    this.sleeveMat.vertexColors = true;
    for (const m of [this.leather, this.tipMat, this.cuffMat, this.sleeveMat]) { m.metalnessMap = null; m.metalness = 0; }
  }

  _glove(rodR) {
    const k = rodR.toFixed(4);
    return this.gloveCache[k] ||= buildGloveGeometry(rodR);
  }

  // Build the held tool with its hands. key = model id.
  setTool(id) {
    this.root.clear();
    this.hands = [];
    const spec = TOOLS[id];
    this.spec = spec; this.id = id;
    if (!spec) return;
    const A = this.game.assets;
    const model = A.models[id + '.hq'] || A.models[id];
    const L = spec.len;
    // pivot sits at the rear grip; the tool hangs off it
    this.pivot = new THREE.Group(); this.root.add(this.pivot);
    this.toolRoot = new THREE.Group(); this.pivot.add(this.toolRoot);
    const rear = spec.grips[0];
    this.toolRoot.position.set(-rear.cx * L, -rear.y * L, -rear.cz * L);
    const mesh = new THREE.Group();
    for (const p of model.parts) { const m = new THREE.Mesh(p.geometry, p.material); mesh.add(m); }
    mesh.scale.setScalar(L);
    this.toolRoot.add(mesh);
    // base orientation: tool head axis (+/-Y) to the pose direction, then roll
    const P = POSES[spec.style];
    const dir = V(P.dir).normalize();
    let q;
    if (spec.axis) {
      // align two directions at once: shaft -> pose direction, upLocal -> world up
      const basis = (a, b) => { const x = a.clone().normalize(), z = new THREE.Vector3().crossVectors(x, b).normalize(), y = new THREE.Vector3().crossVectors(z, x); return new THREE.Matrix4().makeBasis(x, y, z); };
      const Lm = basis(V(spec.axis), V(spec.upLocal)), Wm = basis(dir, new THREE.Vector3(0, 1, 0));
      q = new THREE.Quaternion().setFromRotationMatrix(Wm.multiply(Lm.transpose()));
    } else {
      q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, spec.head, 0), dir);
      q.premultiply(new THREE.Quaternion().setFromAxisAngle(dir, spec.roll));
    }
    this.baseQ = q;
    this.basePos = V(P.pos);
    // gloves
    for (const g of spec.grips) {
      const rodR = g.r * L;
      const geo = this._glove(rodR);
      const hand = new THREE.Group();
      const inner = new THREE.Group();
      inner.add(new THREE.Mesh(geo.leather, this.leather), new THREE.Mesh(geo.tips, this.tipMat), new THREE.Mesh(geo.cuff, this.cuffMat));
      if (g.hand === 'L') inner.scale.z = -1;          // mirror into a left hand
      if (g.flip) inner.rotation.x = Math.PI;           // thumb toward the other end
      hand.add(inner);
      hand.position.set(g.cx * L, g.y * L, g.cz * L);
      this.toolRoot.add(hand);
      // sleeve from the wrist toward an elbow below the screen
      const sleeve = new THREE.Mesh(this._sleeveGeo ||= sleeveGeometry(), this.sleeveMat);
      sleeve.material.side = THREE.DoubleSide;
      this.root.add(sleeve);
      const roll = new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.012, 8, 24), this.rollMat ||= Object.assign(this.sleeveMat.clone(), { vertexColors: false }));
      this.root.add(roll);
      this.hands.push({ g, hand, inner, wrist: geo.wrist.clone(), sleeve, roll, elbow: V((P.elbows || [[0.32, -0.5, 0.1], [-0.1, -0.55, 0.0]])[g.hand === 'R' ? 0 : 1]) });
    }
    this.root.traverse(o => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
    this.cur.p.copy(this.basePos); this.cur.q.copy(this.baseQ);
  }

  static get poses() { return POSES; }
  static get tools() { return TOOLS; }

  impact() { this.recover = 0; this.lastImpact = this.t; }

  _sunVisible(sunDir) {
    const G = this.game, cam = G.camera.position, p = new THREE.Vector3();
    for (let t = 0.6; t < 45; t += 0.8 + t * 0.08) {
      p.copy(cam).addScaledVector(sunDir, t);
      if (p.y > 30) break;
      if (G.pile.surfaceAt(p.x, p.z) > p.y) return 0;
      for (const b of G.yard.colliders) if (b.containsPoint(p)) return 0;
    }
    return 1;
  }

  update(dt, { digProgress, moving, sprint, bob, bobAmt, mouseDx, mouseDy, visible, scanning, vy }) {
    const G = this.game;
    this.t += dt;
    this.root.visible = visible && !!this.spec;
    // copy the main camera's orientation and lens
    this.camera.quaternion.copy(G.camera.quaternion);
    this.camera.aspect = G.camera.aspect; this.camera.updateProjectionMatrix();
    // lighting
    const S = G.sky;
    this.scene.environment = G.scene.environment;
    this.scene.environmentIntensity = G.scene.environmentIntensity;
    this.sunVis += ((this._sunVisible(S.sunDir) ? 1 : 0) - this.sunVis) * Math.min(1, dt * 6);
    this.sun.position.copy(S.sunDir).multiplyScalar(10); this.sun.color.copy(S.sun.color);
    this.sun.intensity = S.sun.intensity * (0.12 + 0.88 * this.sunVis);
    this.moon.position.copy(S.moon.position).sub(S.moon.target.position).normalize().multiplyScalar(10); this.moon.intensity = S.moon.intensity;
    this.hemi.color.copy(S.hemi.color); this.hemi.groundColor.copy(S.hemi.groundColor); this.hemi.intensity = S.hemi.intensity * 1.1;
    this.torch.intensity = G.torch.intensity * 0.06;
    // warm fill from the nearest fire or burner
    let fire = 0;
    for (const l of G.lights.points) if (l.intensity > 0) { const d = l.position.distanceTo(G.camera.position); if (d < l.distance) fire = Math.max(fire, l.intensity * (1 - d / l.distance) ** 2); }
    this.fill.intensity = Math.min(1.5, fire * 0.05);
    if (!this.spec) return;

    // ---- animation ----
    const K = KEYS[this.spec.style];
    const target = { p: new THREE.Vector3(), r: new THREE.Vector3() };
    const add = (k, w) => { target.p.addScaledVector(V(k.p), w); target.r.addScaledVector(V(k.r), w); };
    let speed = 14;
    this.recover = Math.min(1, this.recover + dt / 0.38);
    if (this.recover < 1) {
      // strike -> lift -> rest
      const t = this.recover;
      if (t < 0.45) { add(K.hit, 1 - ease(t / 0.45)); add(K.lift, ease(t / 0.45)); }
      else add(K.lift, 1 - ease((t - 0.45) / 0.55));
      speed = 22;
    } else if (digProgress > 0) {
      const p = digProgress;
      if (p < 0.7) add(K.wind, ease(p / 0.7));
      else { const k = easeIn((p - 0.7) / 0.3); add(K.wind, 1 - k); add(K.hit, k); speed = 40; }
    }
    // scanning: slow sweep of the coil
    if (scanning) { this.sweep += dt; target.r.y += Math.sin(this.sweep * 1.6) * 0.22; target.p.x += Math.sin(this.sweep * 1.6) * 0.03; }
    // idle breathing and walk bob
    target.p.y += Math.sin(this.t * 1.7) * 0.004 + Math.abs(Math.sin(bob)) * 0.018 * bobAmt;
    target.p.x += Math.cos(bob) * 0.012 * bobAmt;
    target.r.z += Math.cos(bob) * 0.02 * bobAmt;
    if (sprint && moving) { target.p.add(V([0.05, -0.1, 0.06])); target.r.add(V([-0.35, 0.35, 0.15])); }
    target.p.y += Math.max(-0.06, Math.min(0.06, -vy * 0.006));
    // weight: the tool lags behind quick mouse movement
    this.lag.x += (Math.max(-40, Math.min(40, mouseDx)) * 0.0009 - this.lag.x) * Math.min(1, dt * 10);
    this.lag.y += (Math.max(-40, Math.min(40, mouseDy)) * 0.0009 - this.lag.y) * Math.min(1, dt * 10);
    target.r.y += this.lag.x; target.r.x += this.lag.y;
    target.p.x -= this.lag.x * 0.25;

    const wantP = this.basePos.clone().add(target.p);
    const wantQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(target.r.x, target.r.y, target.r.z, 'YXZ')).multiply(this.baseQ);
    const k = 1 - Math.exp(-speed * dt);
    this.cur.p.lerp(wantP, k);
    this.cur.q.slerp(wantQ, k);
    this.pivot.position.copy(this.cur.p);
    this.pivot.quaternion.copy(this.cur.q);

    // ---- hands follow the handle, forearms reach back to the elbows ----
    this.root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(this.toolRoot.matrixWorld).invert();
    for (const h of this.hands) {
      const elbowW = h.elbow.clone().applyMatrix4(this.root.matrixWorld);
      const e = elbowW.clone().applyMatrix4(inv);
      const dx = e.x - h.hand.position.x, dz = e.z - h.hand.position.z;
      h.hand.rotation.y = Math.atan2(dz, -dx) * (h.g.hand === 'L' ? 1 : 1);
      h.hand.updateMatrixWorld(true);
      const wristW = h.wrist.clone().applyMatrix4(h.inner.matrixWorld);
      const a = this.root.worldToLocal(wristW.clone()), b = h.elbow.clone();
      const mid = a.clone().add(b).multiplyScalar(0.5), len = a.distanceTo(b);
      h.sleeve.position.copy(mid);
      h.sleeve.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      h.sleeve.scale.set(1, len, 1);
      h.roll.position.copy(a.clone().lerp(b, 0.035 / len));
      h.roll.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), b.clone().sub(a).normalize());
    }
  }
}
