// Plume lab page: deck.gl scene, settings panel and timeline.
// The simulation and site come from plume-core.js.

// Load the self-hosted deck.gl 9.4.1 bundle (see /vendor/README.md). Started on
// demand, so a small touch screen can be asked first.
const DECK_URL = '/vendor/deck.gl-9.4.1/dist.min.js';
window.__loadDeck = () => window.__deckLoad || (window.__deckLoad = new Promise(resolve => {
  if (window.deck) return resolve({ ok: true });
  const s = document.createElement('script');
  const timer = setTimeout(() => resolve({ ok: false, why: 'timed out' }), 20000);
  s.onload = () => { clearTimeout(timer); resolve(window.deck ? { ok: true } : { ok: false, why: 'loaded, but no deck object' }); };
  s.onerror = () => { clearTimeout(timer); resolve({ ok: false, why: 'blocked or failed' }); };
  s.src = DECK_URL;
  document.head.appendChild(s);
}));

// Embed mode (?embed): the map alone, for the case study's opt-in interactive
// figure. The case study (same origin) frames this page, picks the look with
// ?preset=initial|tuned or window.plumeEmbed.setPreset(), and hears back by
// postMessage: { type: 'plume-ready' } once the plume is drawn, or
// { type: 'plume-error', message } if it can't start.
const PARAMS = new URLSearchParams(location.search);
const EMBED = PARAMS.has('embed');
if (EMBED) document.documentElement.classList.add('embed');
function tellParent(msg) {
  if (EMBED && window.parent !== window) window.parent.postMessage(msg, location.origin);
}

function showProblem(msg) {
  tellParent({ type: 'plume-error', message: msg });
  const el = document.getElementById('loading');
  if (!el) return;
  el.classList.add('problem');
  el.textContent = msg;
}
window.addEventListener('error', e => showProblem('Something went wrong while drawing: ' + (e.message || e)));
function boot() {
  window.__loadDeck().then(r => {
    if (!r.ok) { showProblem('deck.gl did not load (' + r.why + '). Try reloading the page.'); return; }
    try { initPage(); }
    catch (e) { console.error(e); showProblem('The page failed to start: ' + (e && e.message ? e.message : e)); }
  });
}
// Fill each slider's track up to its handle (WebKit/Blink have no native progress).
// Run once now, so the panel's starting values show before the lab loads.
function paintRanges() {
  for (const r of document.querySelectorAll('input[type=range]')) {
    const min = parseFloat(r.min) || 0, max = parseFloat(r.max) || 100;
    r.style.setProperty('--fill', ((parseFloat(r.value) - min) / (max - min) * 100) + '%');
  }
}
document.addEventListener('input', e => { if (e.target.type === 'range') paintRanges(); });
paintRanges();
// On a small touch screen, ask first: the simulation is built in the browser.
// (Not in embed mode: the case study already asked.)
const smallTouch = !EMBED && window.matchMedia && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
if (smallTouch) {
  document.getElementById('gate').hidden = false;
  document.querySelector('aside').inert = true; // nothing to set until the lab loads
  document.getElementById('loading').textContent = '';
  document.getElementById('gate-go').addEventListener('click', () => {
    document.getElementById('gate').hidden = true;
    document.querySelector('aside').inert = false;
    document.getElementById('loading').textContent = 'Loading deck.gl…';
    boot();
  });
} else boot();
function initPage() {
  let firstFrame = true, readySent = false;
  const { Deck, MapView, COORDINATE_SYSTEM, ScatterplotLayer, SolidPolygonLayer, PathLayer, ColumnLayer,
          LightingEffect, AmbientLight, DirectionalLight, LinearInterpolator } = deck;

  // Arbitrary origin: the scene is in meters around it. No basemap, no real location.
  const ORIGIN = [-100, 40];
  const M_PER_DEG_LNG = 111320 * Math.cos(ORIGIN[1] * Math.PI / 180);
  const SITE_CENTER = [200, 0]; // meters, roughly the middle of the plume
  // Default camera.
  const VIEW = { longitude: -99.9971, latitude: 40.000159, zoom: 15.67, pitch: 63.5, bearing: -34.7, maxPitch: 85 };

  const PRESETS = {
    // "Brett's" in the panel.
    tuned:   { count: 39000, radius: 3, units: 'meters', blend: 'hsl',
               // Stops are evenly spaced.
               stops: { min: ['#2f5bea', 0], low: ['#29e88d', 1 / 3], high: ['#d3d714', 2 / 3], max: ['#e3261c', 1] },
               alow: 0.15, ahigh: 0.7, depthWrite: true, depthTest: true, blending: 'normal',
               maxPitch: 85, minZoom: 13.5, panRange: 3000, shadow: true, shadowAlpha: 0.22, tint: 'sand' },
    // "Default" in the panel.
    initial: { count: 39000, radius: 5, units: 'meters', blend: 'rgb',
               stops: { min: ['#56b6f5', 0], low: ['#848ff1', 1 / 3], high: ['#b267ec', 2 / 3], max: ['#e040e8', 1] },
               alow: 0.45, ahigh: 1, depthWrite: false, depthTest: true, blending: 'normal',
               shadow: false }
  };
  const clone = o => JSON.parse(JSON.stringify(o));
  const S = clone(PRESETS.tuned);
  const firstPreset = PRESETS[PARAMS.get('preset')] ? PARAMS.get('preset') : 'tuned';
  if (firstPreset !== 'tuned') Object.assign(S, clone(PRESETS[firstPreset]));
  // Embed: the case study's camera angle. Its Before / After stills are captured
  // at this angle, so the live map takes their place without the camera moving:
  // if this changes, re-capture the stills (window.plumeEmbed.getView/setView help).
  // Narrower frames pull back further, so the plume still fits.
  const EMBED_VIEW = { longitude: -99.997435, latitude: 39.999814, pitch: 36.69, bearing: -110.44, altitude: 1.851 };
  const embedZoom = () => 15.22 + Math.log2(Math.min(1, innerWidth / 800));
  // Full page: the default zoom suits a map at least 800 × 560 px; smaller maps
  // (phones, narrow windows) pull back so the whole plume still fits.
  const BASE_ZOOM = VIEW.zoom, stageEl = document.getElementById('stage');
  const fitZoom = () => BASE_ZOOM + Math.log2(Math.min(1, stageEl.clientWidth / 800, stageEl.clientHeight / 560));
  const defaultZoom = () => EMBED ? embedZoom() : fitZoom();
  if (EMBED) Object.assign(VIEW, EMBED_VIEW);
  VIEW.zoom = defaultZoom();
  // Embed: no scroll-zoom (the page must keep scrolling) and no panning; a drag
  // turns and tilts the camera. On touch screens the map doesn't take gestures at
  // all, so swiping over it still scrolls the case study.
  const coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  const controllerProps = () => !EMBED ? { maxBounds: bounds() }
    : coarse ? false
    : { scrollZoom: false, dragMode: 'rotate', doubleClickZoom: false, touchZoom: false, keyboard: false };

  const STOP_KEYS = ['min', 'low', 'high', 'max'];
  // Ground tint: per-channel multipliers for the terrain, roads, pads and buildings.
  const TINTS = { neutral: [1, 1, 1], slate: [0.84, 0.95, 1.14], sage: [0.88, 1.07, 0.9], sand: [1.12, 1.0, 0.8] };
  const tinted = (c, strength = 1) => {
    const m = TINTS[S.tint] || TINTS.neutral;
    return [0, 1, 2].map(k => Math.max(0, Math.min(255, Math.round(c[k] * (1 + (m[k] - 1) * strength))))).concat([c[3] === undefined ? 255 : c[3]]);
  };
  const rampFromState = () => buildRampStops({ stops: STOP_KEYS.map(k => S.stops[k]), blend: S.blend, alphaLow: S.alow, alphaHigh: S.ahigh });
  // ---------- Simulation snapshots ----------
  // Every time step is generated once, at the point-count slider's maximum, in a
  // background worker. The slider then draws only the first N points of each snapshot
  // (they're in random order, so that's a fair random subset): no regeneration.
  const MAX_POINTS = 60000, STEPS = 30;
  const snaps = new Array(STEPS);
  let built = 0, cur = 0;
  const EMPTY = { positions: new Float32Array(0), values: new Uint8Array(0), footprint: [] };
  const snap = () => snaps[cur] || EMPTY;
  const site = generateSite();
  const roads = generateRoads();
  let ramp = rampFromState();
  let rampKey = 0;

  const lighting = new LightingEffect({
    ambient: new AmbientLight({ color: [255, 255, 255], intensity: 1.15 }),
    sun: new DirectionalLight({ color: [255, 248, 238], intensity: 1.6, direction: [-1.2, -2.5, -3] })
  });

  const common = { coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS, coordinateOrigin: ORIGIN };
  const GROUND = [{ poly: [[-5000, -5000], [5400, -5000], [5400, 5000], [-5000, 5000]] }];

  function plumeParameters() {
    const add = S.blending === 'additive';
    return {
      depthWriteEnabled: S.depthWrite,
      depthCompare: S.depthTest ? 'less-equal' : 'always',
      blend: true,
      blendColorOperation: 'add',
      blendColorSrcFactor: 'src-alpha',
      blendColorDstFactor: add ? 'one' : 'one-minus-src-alpha',
      blendAlphaOperation: 'add',
      blendAlphaSrcFactor: 'one',
      blendAlphaDstFactor: add ? 'one' : 'one-minus-src-alpha'
    };
  }

  // The plume's data: the current snapshot's positions plus colors written from the ramp.
  // deck.gl re-uploads the buffers whenever it gets a new data object, so the same object
  // is reused until the step, the ramp or the point count changes (not on every redraw).
  const colorBuf = new Uint8Array(MAX_POINTS * 4);
  let lutFlat = null, lutKey = -1, plumeMemo = { key: '', data: [] };
  function plumeData() {
    const sn = snap();
    if (!sn.values.length) return [];
    const length = Math.min(S.count, sn.values.length), key = cur + '|' + rampKey + '|' + length;
    if (plumeMemo.key === key) return plumeMemo.data;
    if (!plumeMemo.key.startsWith(cur + '|' + rampKey + '|')) {
      if (lutKey !== rampKey) { lutFlat = new Uint8Array(1024); ramp.forEach((c, i) => lutFlat.set(c, i * 4)); lutKey = rampKey; }
      const v = sn.values;
      for (let i = 0; i < v.length; i++) { const o = v[i] * 4, j = i * 4; colorBuf[j] = lutFlat[o]; colorBuf[j + 1] = lutFlat[o + 1]; colorBuf[j + 2] = lutFlat[o + 2]; colorBuf[j + 3] = lutFlat[o + 3]; }
    }
    plumeMemo = { key, data: { length, attributes: {
      getPosition: { value: sn.positions, size: 3 },
      getFillColor: { value: colorBuf, size: 4, normalized: true } } } };
    return plumeMemo.data;
  }

  function layers() {
    const pk = [S.depthWrite, S.depthTest, S.blending].join('|');
    return [
      new SolidPolygonLayer({ ...common, id: 'ground', data: GROUND,
        getPolygon: d => d.poly, getFillColor: tinted([46, 49, 52, 255]), material: false, updateTriggers: { getFillColor: S.tint } }),
      new PathLayer({ ...common, id: 'roads', data: roads, getPath: d => d.path, getColor: tinted([96, 98, 100, 255], 0.8), updateTriggers: { getColor: S.tint },
        getWidth: 9, widthUnits: 'meters', capRounded: false }),
      new SolidPolygonLayer({ ...common, id: 'shadow', visible: S.shadow,
        data: snap().footprint.map(sh => [sh.outer, ...sh.holes].map(r => r.map(([x, y]) => [x, y, 0.7]))),
        getPolygon: d => d, getFillColor: [255, 255, 255, Math.round(S.shadowAlpha * 255)], material: false,
        parameters: { depthWriteEnabled: false }, updateTriggers: { getFillColor: S.shadowAlpha } }),
      new PathLayer({ ...common, id: 'shadow-outline', visible: S.shadow,
        data: snap().footprint.flatMap(sh => [sh.outer, ...sh.holes]).map(r => r.concat([r[0]]).map(([x, y]) => [x, y, 0.8])),
        getPath: d => d, getColor: [255, 255, 255, 200], getWidth: 3, widthUnits: 'pixels',
        jointRounded: true, parameters: { depthWriteEnabled: false } }),
      new SolidPolygonLayer({ ...common, id: 'site', data: site, extruded: true, wireframe: false,
        getPolygon: d => d.poly, getElevation: d => d.h, getFillColor: d => tinted(d.color, d.kind === 'tank' ? 0.45 : 0.75), updateTriggers: { getFillColor: S.tint },
        material: { ambient: 0.42, diffuse: 0.62, shininess: 12, specularColor: [30, 30, 30] } }),
      new ScatterplotLayer({ ...common, id: 'plume-' + pk, data: plumeData(),
        getRadius: 1, radiusScale: S.radius, radiusUnits: S.units, radiusMinPixels: 0.5,
        billboard: true, antialiasing: true, stroked: false, filled: true,
        opacity: 1, parameters: plumeParameters() })
    ];
  }

  let lastView = VIEW;
  let cameraMoved = false; // set once the visitor moves the map; Reset view clears it
  const canvasEl = document.getElementById('deck-canvas');
  const deckgl = new Deck({
    canvas: canvasEl,
    views: new MapView({ repeat: false }),
    initialViewState: VIEW,
    controller: controllerProps(),
    effects: [lighting],
    layers: layers(),
    deviceProps: { webgl: { preserveDrawingBuffer: true } },
    glOptions: { preserveDrawingBuffer: true },
    onViewStateChange: ({ viewState, interactionState: i }) => {
      lastView = viewState;
      if (i && (i.isDragging || i.isPanning || i.isRotating || i.isZooming)) cameraMoved = true;
    },
    onError: e => showProblem('deck.gl reported an error: ' + (e && e.message ? e.message : e)),
    onAfterRender: () => {
      if (firstFrame) { firstFrame = false; const el = document.getElementById('loading'); if (el && !el.classList.contains('problem')) el.remove(); }
      if (!readySent && snaps[0]) { readySent = true; tellParent({ type: 'plume-ready' }); }
    }
  });

  // ---------- UI ----------
  const $ = id => document.getElementById(id);
  const fmt = {
    count: v => Number(v).toLocaleString(), radius: v => v + (S.units === 'meters' ? ' m' : ' px'),
    alow: v => Math.round(v * 100) + '%', ahigh: v => Math.round(v * 100) + '%',
  };
  function syncUI() {
    for (const k of ['count', 'radius']) { $(k).value = S[k]; $(k + '-v').textContent = fmt[k](S[k]); }
    // Opacity is deck.gl's alpha, shown as a percentage.
    for (const k of ['alow', 'ahigh']) { $(k).value = S[k]; $(k + '-v').textContent = fmt[k](S[k]); }
    setRadio('units', S.units); setRadio('blending', S.blending); setRadio('depthWrite', S.depthWrite ? 'on' : 'off');
    for (const k of STOP_KEYS) {
      const [hex] = S.stops[k];
      $('c-' + k).value = hex; $('h-' + k).value = hex; $('h-' + k).classList.remove('bad');
    }
    syncRampAlpha();
    drawLegend();
  }
  // High and Low have no alpha of their own: their disabled sliders show where the
  // ramp from Min alpha to Max alpha passes through them.
  function syncRampAlpha() {
    for (const k of ['low', 'high']) {
      const a = S.alow + (S.ahigh - S.alow) * S.stops[k][1];
      $('a-' + k).value = a; $('a-' + k + '-v').textContent = Math.round(a * 100) + '%';
    }
    paintRanges();
  }
  function drawLegend() {
    const c = $('legend'), g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    for (let x = 0; x < c.width; x++) {
      const [r, gr, b, a] = ramp[Math.round(x / (c.width - 1) * 255)];
      g.fillStyle = `rgba(${r},${gr},${b},${a / 255})`; g.fillRect(x, 0, 1, c.height);
    }
  }
  function refresh(opts = {}) {
    if (opts.ramp) { ramp = rampFromState(); rampKey++; drawLegend(); }
    deckgl.setProps({ layers: layers() });
  }
  // The Settings switcher: Default (initial), Brett's (tuned) or Custom. Any change
  // to a setting calls markPreset(null): Custom becomes selectable and selected, and
  // keeps a copy of the settings so picking it again after a preset brings them back.
  let customState = null;
  function setRadio(name, value) {
    for (const r of document.querySelectorAll(`input[name=${name}]`)) r.checked = r.value === value;
  }
  function markPreset(name) {
    if (!name) { customState = clone(S); $('preset').querySelector('input[value=custom]').disabled = false; }
    setRadio('preset', name || 'custom');
  }

  const slider = (id, opts) => $(id).addEventListener('input', e => {
    S[id] = parseFloat(e.target.value); $(id + '-v').textContent = fmt[id](S[id]); markPreset(null); refresh(opts);
  });
  slider('count', {}); slider('radius', {});
  for (const id of ['alow', 'ahigh']) $(id).addEventListener('input', e => {
    S[id] = parseFloat(e.target.value); $(id + '-v').textContent = fmt[id](S[id]); markPreset(null); refresh({ ramp: true });
  });
  for (const id of ['alow', 'ahigh']) $(id).addEventListener('input', syncRampAlpha);
  $('units').addEventListener('change', e => {
    S.units = e.target.value;
    // keep spheres a similar on-screen size when switching units
    S.radius = S.units === 'pixels' ? 4 : 3.5; markPreset(null); syncUI(); refresh();
  });
  for (const k of STOP_KEYS) {
    const setColor = hex => { S.stops[k][0] = hex; $('c-' + k).value = hex; $('h-' + k).value = hex; markPreset(null); refresh({ ramp: true }); };
    $('c-' + k).addEventListener('input', e => setColor(e.target.value));
    $('h-' + k).addEventListener('input', e => {
      let v = e.target.value.trim(); if (v && v[0] !== '#') v = '#' + v;
      const ok = /^#[0-9a-fA-F]{6}$/.test(v);
      e.target.classList.toggle('bad', !ok);
      if (ok) { S.stops[k][0] = v.toLowerCase(); $('c-' + k).value = v.toLowerCase(); markPreset(null); refresh({ ramp: true }); }
    });
    // Leaving the field: show the color in use, with its #, in place of any typo.
    $('h-' + k).addEventListener('change', e => { e.target.value = S.stops[k][0]; e.target.classList.remove('bad'); });
  }
  $('blending').addEventListener('change', e => { S.blending = e.target.value; markPreset(null); refresh(); }); // radios bubble up
  $('depthWrite').addEventListener('change', e => { S.depthWrite = e.target.value === 'on'; markPreset(null); refresh(); }); // radios bubble up
  function applyPreset(name) {
    if (!PRESETS[name]) return;
    Object.assign(S, clone(PRESETS[name])); syncUI(); markPreset(name);
    refresh({ ramp: true });
    applyCamera();
  }
  $('preset').addEventListener('change', e => {
    if (e.target.value !== 'custom') { applyPreset(e.target.value); return; }
    if (!customState) return;
    Object.assign(S, clone(customState)); syncUI(); refresh({ ramp: true }); applyCamera();
  });
  // For the case study (same origin) and for re-capturing its stills: the look,
  // and the camera ({ longitude, latitude, zoom, pitch, bearing }).
  window.plumeEmbed = {
    setPreset: applyPreset,
    getView: () => { const v = lastView; return { longitude: v.longitude, latitude: v.latitude, zoom: v.zoom, pitch: v.pitch, bearing: v.bearing }; },
    setView: v => applyCamera({ ...lastView, ...v })
  };
  // ---------- Camera limits ----------
  function bounds() {
    if (S.panRange >= 3000) return null;
    const toLng = m => ORIGIN[0] + m / M_PER_DEG_LNG, toLat = m => ORIGIN[1] + m / 111320;
    return [[toLng(SITE_CENTER[0] - S.panRange), toLat(SITE_CENTER[1] - S.panRange)],
            [toLng(SITE_CENTER[0] + S.panRange), toLat(SITE_CENTER[1] + S.panRange)]];
  }
  function applyCamera(fromView) {
    const v = { ...(fromView || lastView), maxPitch: S.maxPitch, minZoom: S.minZoom, maxZoom: 20 };
    v.pitch = Math.min(v.pitch, S.maxPitch); v.zoom = Math.max(v.zoom, S.minZoom);
    lastView = v;
    deckgl.setProps({ initialViewState: v, controller: controllerProps() });
  }
  // deck.gl only moves the camera when initialViewState differs by value from the
  // last one it got, and the load-time view is identical to VIEW. The reset count
  // makes each press a new value; the transition glides back (or jumps, for
  // readers who ask for reduced motion).
  let resets = 0;
  $('reset-view').addEventListener('click', () => {
    cameraMoved = false;
    applyCamera({
      ...VIEW, zoom: defaultZoom(), resetCount: ++resets,
      transitionDuration: reduceMotion ? 0 : 600,
      transitionInterpolator: new LinearInterpolator(['longitude', 'latitude', 'zoom', 'pitch', 'bearing'])
    });
  });

  // ---------- Timeline ----------
  const STEP_S = 5; // simulated seconds per step
  const PLAY_PATH = 'M4 2l10 6-10 6z', PAUSE_PATH = 'M3 2h4v12H3zM9 2h4v12H9z';
  // Fixed playback speed: 10 steps a second, everywhere (no speed setting).
  const fps = 10;
  let playing = false, lastTick = 0, raf = 0;
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function showStep(k) {
    cur = Math.max(0, Math.min(k, built - 1));
    $('tl-step').value = cur; paintRanges();
    $('tl-time').textContent = 't +' + cur * STEP_S + ' s';
    refresh();
  }
  function setPlaying(on) {
    playing = on && built > 0;
    $('tl-play-icon').setAttribute('d', playing ? PAUSE_PATH : PLAY_PATH);
    $('tl-play').title = $('tl-play').ariaLabel = playing ? 'Pause' : 'Play';
    cancelAnimationFrame(raf);
    if (playing) { lastTick = 0; raf = requestAnimationFrame(tick); }
  }
  function tick(ts) {
    if (!playing) return;
    if (!lastTick || ts - lastTick >= 1000 / fps) {
      lastTick = ts;
      const next = cur + 1;
      if (next < built) showStep(next);
      else if (built === STEPS) showStep(0); // loop once every step exists
      // otherwise hold on the newest step until the next one is built
    }
    raf = requestAnimationFrame(tick);
  }
  $('tl-play').addEventListener('click', () => setPlaying(!playing));
  $('tl-prev').addEventListener('click', () => { setPlaying(false); showStep(cur > 0 ? cur - 1 : built - 1); });
  $('tl-next').addEventListener('click', () => { setPlaying(false); showStep(cur + 1 < built ? cur + 1 : 0); });
  $('tl-step').addEventListener('input', e => { setPlaying(false); showStep(parseInt(e.target.value, 10)); });
  function onBuilt(r) {
    snaps[r.k] = { positions: r.positions, values: r.values, footprint: r.footprint };
    while (built < STEPS && snaps[built]) built++;
    $('tl-progress').textContent = built < STEPS ? 'building ' + built + '/' + STEPS : '';
    if (r.k === 0) { showStep(0); if (!reduceMotion) setPlaying(true); }
  }
  // Generate in a background worker (plume-worker.js, same origin, so the site's CSP
  // allows it); fall back to the main thread, one step at a time, if workers fail.
  function startBuilding() {
    $('tl-progress').textContent = 'building 0/' + STEPS;
    const mainThread = from => { let k = from; const step = () => { if (k >= STEPS) return; onBuilt(buildStep(MAX_POINTS, k++)); setTimeout(step, 0); }; setTimeout(step, 0); };
    let worker;
    try {
      worker = new Worker('/plume-lab/plume-worker.js');
    } catch (e) { mainThread(0); return; }
    worker.onmessage = e => { onBuilt(e.data); if (built === STEPS) worker.terminate(); };
    worker.onerror = e => { if (e.preventDefault) e.preventDefault(); worker.terminate(); mainThread(built); };
    worker.postMessage({ max: MAX_POINTS, steps: STEPS });
  }

  if (EMBED) document.querySelector('.hint').textContent = 'Drag to turn and tilt';
  // Embed: when the frame changes width (a rotated phone, a resized window),
  // refit the zoom and keep the reader's angle.
  if (EMBED) {
    let lastW = innerWidth;
    addEventListener('resize', () => {
      if (Math.abs(innerWidth - lastW) < 2) return;
      lastW = innerWidth;
      applyCamera({ ...lastView, zoom: embedZoom() });
    });
  } else {
    // Full page: refit the zoom to the map's new size, unless the visitor has
    // moved the camera themselves.
    let lastW = stageEl.clientWidth, lastH = stageEl.clientHeight;
    addEventListener('resize', () => {
      const w = stageEl.clientWidth, h = stageEl.clientHeight;
      if (Math.abs(w - lastW) < 2 && Math.abs(h - lastH) < 2) return;
      lastW = w; lastH = h;
      if (!cameraMoved) applyCamera({ ...lastView, zoom: fitZoom() });
    });
  }
  syncUI(); markPreset(firstPreset); applyCamera({ ...VIEW });
  startBuilding();
}
