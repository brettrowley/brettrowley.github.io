// Synthetic plume, generic site, and color ramp. No real data, site or code.
// Pure functions, loaded both by the page (index.html) and by the background
// worker (plume-worker.js).

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------- Synthetic plume: two releases feeding several streams ----------
// Not a dispersion model of any real event. What it aims for:
// a broad, fairly low plume over the plant whose height rises and falls in hills
// and valleys, filled fairly evenly with points, where concentration varies in
// ridges and pockets (high bands, low patches, low specks).
const PLUME = {
  sourceH: 42,        // release A: top of the stack at the origin
  sourceB: [178, -46, 30], // release B: on top of a process unit downwind
  peakPPB: 1753       // top of the legend scale
};
// Each stream: start point, heading (degrees, 0 = +x), length, strength,
// lateral spread growth, meander, and a gentle rise.
const STREAMS = [
  { o: [0, 0, 42],     dir: 9,   len: 330, k: 1.0,  w0: 6, gw: 0.16, mA: 18, mL: 140, rise: 0.02 },
  { o: [0, 0, 42],     dir: -16, len: 260, k: 0.75, w0: 6, gw: 0.14, mA: 14, mL: 110, rise: 0.01 },
  { o: [178, -46, 30], dir: 3,   len: 380, k: 1.0,  w0: 5, gw: 0.10, mA: 16, mL: 170, rise: 0.03 },
  { o: [178, -46, 30], dir: -22, len: 300, k: 0.6,  w0: 5, gw: 0.15, mA: 12, mL: 120, rise: 0.0 }
];
// Small value-noise field for turbulent patchiness.
function makeNoise(seed) {
  const r = mulberry32(seed), P = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) P[i] = r();
  const h = (x, y, z) => P[(((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) >>> 0) & 4095];
  const sm = t => t * t * (3 - 2 * t);
  function n3(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = sm(x - xi), yf = sm(y - yi), zf = sm(z - zi);
    let v = 0;
    for (let dx = 0; dx < 2; dx++) for (let dy = 0; dy < 2; dy++) for (let dz = 0; dz < 2; dz++)
      v += h(xi + dx, yi + dy, zi + dz) * (dx ? xf : 1 - xf) * (dy ? yf : 1 - yf) * (dz ? zf : 1 - zf);
    return v;
  }
  return (x, y, z) => (n3(x, y, z) * 0.6 + n3(x * 2.1 + 17, y * 2.1, z * 2.1) * 0.3 + n3(x * 4.3, y * 4.3 + 5, z * 4.3) * 0.1);
}
function streamFrame(st) {
  const a = st.dir * Math.PI / 180;
  return { ...st, d: [Math.cos(a), Math.sin(a)], n: [-Math.sin(a), Math.cos(a)] };
}
const FRAMES = STREAMS.map(streamFrame);
const lateralSigma = (f, s) => f.w0 + f.gw * s;
const verticalSigma = s => 3 + 0.05 * s;

// ---------- Time steps ----------
// The plume plays as discrete snapshots, 5 s of simulated time apart, played
// back quickly. Each snapshot is a fresh random sample of points;
// between snapshots the plume's outline holds roughly steady while its inside evolves:
// turbulence patches drift downwind, the streams' meanders travel and sway, and the
// hills in the plume's height shift slowly. All of this is synthetic.
const STEP_SECONDS = 5;
const DRIFT = { patch: 3.0, hill: 0.8, morph: 0.004, wave: 0.05, sway: 2.5, swayRate: 0.03 };
function framesAt(t) {
  return STREAMS.map((st, i) => streamFrame({ ...st, dir: st.dir + DRIFT.sway * Math.sin(t * DRIFT.swayRate + i * 1.7), phase: i * 0.9 }));
}
const meanderAt = (f, s, t = 0) => f.mA * Math.sin(s / f.mL * Math.PI - DRIFT.wave * t + (f.phase || 0) * (t ? 1 : 0)) * Math.min(1, s / 60);
// Hills and valleys: a smooth height offset over the ground plane, small near the
// releases and growing downwind, shared by every stream so the plume reads as one body.
const HILLS = makeNoise(57);
const hillAt = (x, y, s, t = 0) => 2 * (HILLS((x - DRIFT.hill * t) / 85, y / 85, 3.7 + DRIFT.morph * t) - 0.5) * 30 * Math.min(1, s / 120);

// Sharper drop-off: stream values move up into yellow/orange (red only in the cores),
// values outside the streams fall quickly into blue, and fewer land in the middle.
function sharpen(v, c = 0.3, k = 10, hiFloor = 0.72, hiPow = 1.5) {
  const f = x => 1 / (1 + Math.exp(-k * (x - c)));
  const s = (f(v) - f(0)) / (f(1) - f(0));
  return Math.min(1, s * (hiFloor + (1 - hiFloor) * Math.pow(v, hiPow)));
}

const TURB = makeNoise(31);
// One snapshot: n points at simulated time step `step` (t = step × 5 s).
// Returns typed arrays: positions [x, y, z, ...] in meters and values 0–255
// (0 = lowest concentration, 255 = the scale's top), in random order, so the
// first N points are a fair random subset of the snapshot.
function generateSnapshot(n, step = 0, seed = 7) {
  const t = step * STEP_SECONDS;
  const rng = mulberry32(seed + step * 7919);
  const F = t ? framesAt(t) : FRAMES;
  const weights = F.map(f => f.len * (0.6 + 0.4 * f.k));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const positions = new Float32Array(n * 3), raw = new Float64Array(n), mul = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // 1. place the point somewhere in the plume (fairly even fill along each stream)
    let u = rng() * wsum, j = 0;
    while (u > weights[j]) { u -= weights[j]; j++; }
    const f = F[j];
    const s = f.len * Math.pow(rng(), 0.85);
    const lat = meanderAt(f, s, t) + lateralSigma(f, s) * gaussian(rng) * 1.15;
    const x = f.o[0] + f.d[0] * s + f.n[0] * lat;
    const y = f.o[1] + f.d[1] * s + f.n[1] * lat;
    let z = f.o[2] + f.rise * s + hillAt(x, y, s, t) + verticalSigma(s) * gaussian(rng) * 1.2;
    if (z < 2) z = 4 - z;
    // 2. concentration there: sum of every stream's narrower core, decaying downstream
    let c = 0;
    for (const g of F) {
      const px = x - g.o[0], py = y - g.o[1];
      const sg = px * g.d[0] + py * g.d[1];
      if (sg < -20 || sg > g.len * 1.15) continue;
      const sc = Math.max(sg, 1);
      const lg = px * g.n[0] + py * g.n[1] - meanderAt(g, sc, t);
      const core = 0.8 * lateralSigma(g, sc), sz = verticalSigma(sc);
      const dz = z - (g.o[2] + g.rise * sc + hillAt(x, y, sc, t));
      const fade = Math.min(1, Math.max(0, (g.len * 1.15 - sg) / (g.len * 0.35)));
      c += g.k * Math.pow(1 + sc / 140, -0.75) * fade *
        Math.exp(-lg * lg / (2 * core * core)) * Math.exp(-dz * dz / (2 * sz * sz * 1.6));
    }
    // 3. turbulence: broad patches of cleaner air that drift downwind over time, and
    //    per-point intermittency, applied after the curve below so low pockets and
    //    specks read as clearly low
    const tn = TURB((x - DRIFT.patch * t) / 70, y / 70, z / 25 + DRIFT.morph * t);
    const m = Math.min(1, Math.max(0, (tn - 0.3) / 0.25));
    let k = 0.15 + 0.85 * m * m * (3 - 2 * m);
    if (rng() < 0.12) k *= 0.25 * (0.3 + rng());
    c *= 0.8 + 0.4 * rng();
    positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z; raw[i] = c; mul[i] = k;
  }
  const ref = raw.slice().sort()[Math.floor(n * 0.96)] || 1;
  const vv = new Float64Array(n);
  for (let i = 0; i < n; i++) vv[i] = Math.pow(raw[i] / ref, 0.3) * mul[i];
  const top = vv.slice().sort()[Math.floor(n * 0.975)] || 1;
  const values = new Uint8Array(n);
  for (let i = 0; i < n; i++) values[i] = Math.round(255 * sharpen(Math.min(1, vv[i] / top)));
  return { positions, values, step, t };
}
// Object form of one snapshot ({ position, v } per point), for the footprint
// tracer and the tests.
function snapshotPoints({ positions, values }, count = values.length) {
  const pts = new Array(count);
  for (let i = 0; i < count; i++) pts[i] = { position: [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]], v: values[i] / 255 };
  return pts;
}
function generatePlume(n, seed = 7) { return snapshotPoints(generateSnapshot(n, 0, seed)); }
// Everything one time step needs: the points, their ground footprint (traced from all
// of them, so it doesn't change with the point-count slider). Used by the background worker and by the main-thread fallback.
function buildStep(max, k) {
  const snap = generateSnapshot(max, k);
  const pts = snapshotPoints(snap);
  return { k, positions: snap.positions, values: snap.values, footprint: plumeFootprint(pts) };
}

// ---------- Generic industrial site (made up; not modeled on any real facility) ----------
function circle(cx, cy, r, sides = 28) {
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return ring;
}
function box(cx, cy, w, d, rot = 0) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]
    .map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}
function generateSite(seed = 11) {
  const rng = mulberry32(seed);
  const S = [];
  const grey = (v, a = 255) => [v, v, v + 4, a];
  // pads (low concrete slabs, slightly raised to avoid z-fighting with the ground)
  S.push({ poly: box(170, 0, 520, 230), h: 0.4, color: [78, 80, 82, 255], kind: 'pad' });
  S.push({ poly: box(140, 300, 560, 260), h: 0.4, color: [72, 73, 72, 255], kind: 'pad' });
  // source unit: the process block the release comes from, plus its stack
  S.push({ poly: box(-8, 0, 58, 40), h: 26, color: grey(120), kind: 'unit' });
  S.push({ poly: circle(0, 0, 3.2, 20), h: PLUME.sourceH - 1, color: grey(150), kind: 'stack' });
  // process units along the plume path (both sides)
  const units = [
    [70, 48, 46, 30, 18], [95, -62, 54, 34, 22], [150, 70, 40, 52, 30], [190, -50, 62, 30, 16],
    [245, 40, 36, 36, 34], [300, -70, 50, 44, 20], [330, 64, 58, 28, 24], [390, -24, 44, 40, 14],
    [430, 82, 38, 30, 28], [470, -82, 52, 30, 18]
  ];
  for (const [x, y, w, d, h] of units) {
    S.push({ poly: box(x, y, w, d, (rng() - 0.5) * 0.06), h, color: grey(100 + Math.floor(rng() * 40)), kind: 'unit' });
    // equipment on top: a few small columns per unit
    const k = 1 + Math.floor(rng() * 3);
    for (let j = 0; j < k; j++) {
      const cx = x + (rng() - 0.5) * w * 0.6, cy = y + (rng() - 0.5) * d * 0.6;
      S.push({ poly: circle(cx, cy, 2.2 + rng() * 2.5, 18), h: h + 8 + rng() * 22, color: grey(140 + Math.floor(rng() * 40)), kind: 'column' });
    }
  }
  // tall stacks; several sit south of the plume so they pass in front of it from the default camera
  // release B sits on top of this unit
  S.push({ poly: circle(PLUME.sourceB[0], PLUME.sourceB[1], 2.4, 18), h: PLUME.sourceB[2] - 1, color: grey(150), kind: 'stack' });
  for (const [x, y, r, h] of [[135, -52, 3.5, 80], [228, -66, 3, 72], [318, -78, 4, 90], [395, -88, 3, 70], [300, 66, 3, 62], [60, 120, 2.6, 52]]) {
    S.push({ poly: circle(x, y, r, 20), h, color: grey(165), kind: 'stack' });
  }
  // pipe racks
  S.push({ poly: box(200, -20 + 0, 420, 7), h: 9, color: grey(95), kind: 'rack' });
  S.push({ poly: box(40, 0, 7, 200), h: 9, color: grey(95), kind: 'rack' });
  // tank farm north of the plume
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 6; c++) {
      const x = -40 + c * 66 + (r % 2) * 22, y = 225 + r * 62;
      const rad = 16 + rng() * 6;
      S.push({ poly: circle(x, y, rad, 32), h: 11 + rng() * 6, color: [196, 196, 192, 255], kind: 'tank' });
    }
  }
  // a second, smaller tank row south-west, out of the plume's way
  for (let c = 0; c < 4; c++) {
    S.push({ poly: circle(-120 + c * 48, -210, 14 + rng() * 4, 32), h: 10 + rng() * 5, color: [188, 188, 184, 255], kind: 'tank' });
  }
  return S;
}
function generateRoads() {
  const W = 1;
  return [
    { path: [[-300, -160, W], [700, -160, W]] },
    { path: [[-300, 150, W], [700, 150, W]] },
    { path: [[-60, -400, W], [-60, 450, W]] },
    { path: [[520, -400, W], [520, 450, W]] },
    { path: [[260, -160, W], [260, 150, W]] }
  ];
}

// ---------- Color ramp with alpha ----------
function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}
function hslToRgb([h, s, l]) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  let rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgb.map(v => Math.round((v + m) * 255));
}
// blend: 'rgb' (straight line) | 'hue-green' (around the wheel through green/yellow) | 'hue-magenta'
function buildRamp({ low, high, blend, alphaLow, alphaHigh }) {
  const lo = hexToRgb(low), hi = hexToRgb(high);
  const hl = rgbToHsl(lo), hh = rgbToHsl(hi);
  const up = ((hh[0] - hl[0]) % 360 + 360) % 360; // degrees going up the wheel
  const passesGreenUp = ((100 - hl[0]) % 360 + 360) % 360 <= up;
  let dh;
  if (blend === 'hue-green') dh = passesGreenUp ? up : up - 360;
  else dh = passesGreenUp ? up - 360 : up;
  const lut = new Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let rgb;
    if (blend === 'rgb') rgb = lo.map((c, k) => Math.round(c + (hi[k] - c) * t));
    else rgb = hslToRgb([hl[0] + dh * t, hl[1] + (hh[1] - hl[1]) * t, hl[2] + (hh[2] - hl[2]) * t]);
    const a = Math.round(255 * (alphaLow + (alphaHigh - alphaLow) * t));
    lut[i] = [rgb[0], rgb[1], rgb[2], a];
  }
  return lut;
}

// Four-stop ramp. stops: [[hex, position 0..1], ...] in any order; blend: 'hsl'
// (around the color wheel, the short way, between neighboring stops) or 'rgb'.
// Below the first stop and above the last, the end colors hold. Alpha rises
// linearly from alphaLow (value 0) to alphaHigh (value 1), independent of the stops.
function buildRampStops({ stops, blend, alphaLow, alphaHigh }) {
  const S = stops.map(([hex, pos]) => ({ rgb: hexToRgb(hex), hsl: rgbToHsl(hexToRgb(hex)), pos: Math.min(1, Math.max(0, pos)) }))
    .sort((a, b) => a.pos - b.pos);
  const lut = new Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let rgb;
    if (t <= S[0].pos) rgb = S[0].rgb;
    else if (t >= S[S.length - 1].pos) rgb = S[S.length - 1].rgb;
    else {
      let j = 0;
      while (j < S.length - 2 && t > S[j + 1].pos) j++;
      const a = S[j], b = S[j + 1];
      const u = b.pos > a.pos ? (t - a.pos) / (b.pos - a.pos) : 1;
      if (blend === 'rgb') rgb = a.rgb.map((c, k) => Math.round(c + (b.rgb[k] - c) * u));
      else {
        let dh = b.hsl[0] - a.hsl[0];
        if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
        // a grey stop has no hue: borrow its neighbor's
        const ha = a.hsl[1] < 0.02 ? b.hsl[0] : a.hsl[0];
        if (a.hsl[1] < 0.02 || b.hsl[1] < 0.02) dh = 0;
        rgb = hslToRgb([ha + dh * u, a.hsl[1] + (b.hsl[1] - a.hsl[1]) * u, a.hsl[2] + (b.hsl[2] - a.hsl[2]) * u]);
      }
    }
    lut[i] = [rgb[0], rgb[1], rgb[2], Math.round(255 * (alphaLow + (alphaHigh - alphaLow) * t))];
  }
  return lut;
}

// ---------- Ground footprint ("shadow") of the plume ----------
// Points are dropped onto a grid, blurred, and traced at a threshold with
// marching squares, giving smooth outline rings (outer rings plus holes).
function densityGrid(pts, cell, margin) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { const [x, y] = p.position; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  x0 -= margin; y0 -= margin; x1 += margin; y1 += margin;
  const nx = Math.ceil((x1 - x0) / cell) + 1, ny = Math.ceil((y1 - y0) / cell) + 1;
  const g = new Float32Array(nx * ny);
  for (const p of pts) {
    const i = Math.round((p.position[0] - x0) / cell), j = Math.round((p.position[1] - y0) / cell);
    g[j * nx + i] += 1;
  }
  return { g, nx, ny, x0, y0, cell };
}
function blurGrid({ g, nx, ny }, sigma) {
  const r = Math.ceil(sigma * 3), k = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-i * i / (2 * sigma * sigma)));
  const ks = k.reduce((a, b) => a + b, 0);
  const tmp = new Float32Array(nx * ny), out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let v = 0; for (let d = -r; d <= r; d++) { const ii = i + d; if (ii >= 0 && ii < nx) v += g[j * nx + ii] * k[d + r]; }
    tmp[j * nx + i] = v / ks;
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let v = 0; for (let d = -r; d <= r; d++) { const jj = j + d; if (jj >= 0 && jj < ny) v += tmp[jj * nx + i] * k[d + r]; }
    out[j * nx + i] = v / ks;
  }
  return out;
}
function ringArea(r) { let a = 0; for (let i = 0; i < r.length; i++) { const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % r.length]; a += x1 * y2 - x2 * y1; } return a / 2; }
function pointInRing([x, y], r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function chaikin(r, iters = 2) {
  for (let t = 0; t < iters; t++) {
    const o = [];
    for (let i = 0; i < r.length; i++) {
      const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % r.length];
      o.push([0.75 * x1 + 0.25 * x2, 0.75 * y1 + 0.25 * y2], [0.25 * x1 + 0.75 * x2, 0.25 * y1 + 0.75 * y2]);
    }
    r = o;
  }
  return r;
}
// Marching squares on grid nodes; returns [{outer, holes}] in meters.
function traceContours(field, { nx, ny, x0, y0, cell }, t, minArea = 300) {
  const f = (i, j) => field[j * nx + i];
  const pos = {}, adj = {};
  const edgePt = (id) => {
    if (pos[id]) return id;
    const [kind, i, j] = id.split(',').map((v, n) => n ? +v : v);
    const a = kind === 'h' ? [i, j, i + 1, j] : [i, j, i, j + 1];
    const fa = f(a[0], a[1]), fb = f(a[2], a[3]);
    const u = fb !== fa ? (t - fa) / (fb - fa) : 0.5;
    pos[id] = [x0 + (a[0] + (a[2] - a[0]) * u) * cell, y0 + (a[1] + (a[3] - a[1]) * u) * cell];
    return id;
  };
  const link = (p, q) => { (adj[p] = adj[p] || []).push(q); (adj[q] = adj[q] || []).push(p); };
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const A = f(i, j), B = f(i + 1, j), C = f(i + 1, j + 1), D = f(i, j + 1);
    const c = (A >= t) | ((B >= t) << 1) | ((C >= t) << 2) | ((D >= t) << 3);
    if (c === 0 || c === 15) continue;
    const e0 = `h,${i},${j}`, e1 = `v,${i + 1},${j}`, e2 = `h,${i},${j + 1}`, e3 = `v,${i},${j}`;
    const centerIn = (A + B + C + D) / 4 >= t;
    const segs = {
      1: [[e3, e0]], 2: [[e0, e1]], 3: [[e3, e1]], 4: [[e1, e2]], 6: [[e0, e2]], 7: [[e2, e3]],
      8: [[e2, e3]], 9: [[e0, e2]], 11: [[e1, e2]], 12: [[e1, e3]], 13: [[e0, e1]], 14: [[e3, e0]],
      5: centerIn ? [[e0, e1], [e2, e3]] : [[e3, e0], [e1, e2]],
      10: centerIn ? [[e3, e0], [e1, e2]] : [[e0, e1], [e2, e3]]
    }[c];
    for (const [p, q] of segs) link(edgePt(p), edgePt(q));
  }
  const seen = new Set(), rings = [];
  for (const start of Object.keys(adj)) {
    if (seen.has(start)) continue;
    const ring = []; let prev = null, cur = start;
    while (cur && !seen.has(cur)) {
      seen.add(cur); ring.push(pos[cur]);
      const next = adj[cur].find(n => n !== prev && !seen.has(n));
      prev = cur; cur = next;
    }
    if (ring.length > 3 && Math.abs(ringArea(ring)) >= minArea) rings.push(chaikin(ring));
  }
  rings.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
  const shapes = [];
  for (const r of rings) {
    const depth = rings.filter(o => o !== r && Math.abs(ringArea(o)) > Math.abs(ringArea(r)) && pointInRing(r[0], o)).length;
    if (depth % 2 === 0) shapes.push({ outer: r, holes: [] });
    else {
      const host = shapes.filter(s => pointInRing(r[0], s.outer)).pop();
      if (host) host.holes.push(r);
    }
  }
  return shapes;
}
function plumeFootprint(pts, { cell = 8, sigma = 1.3, level = 0.12 } = {}) {
  const grid = densityGrid(pts, cell, 6 * cell);
  const field = blurGrid(grid, sigma);
  const nz = Array.from(field).filter(v => v > 0).sort((a, b) => a - b);
  const ref = nz[Math.floor(nz.length * 0.95)] || 1;
  return traceContours(field, grid, level * ref);
}
