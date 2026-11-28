import { haversine, toMGRS, snapToMGRS, makeProjection, pointInRing, milesToM, mToMiles } from './geo.js';
import { buildPool, generateCourse, regeneratePoint, courseLength, mulberry32 } from './generate.js';
import { findBoundaries, fetchConstraints, fetchTrails, searchPlace, bboxOfLL, TRAIL_STYLE } from './osm.js';
import { contoursFromElevation, INTERVALS, levelLabel } from './contours.js';
import { boxFromSquares } from './mgrsbox.js';
import { listMaps, deleteMap, importPdf, createPrivateLayer } from './privatemap.js';
import { fetchExtraTrails, summarize, SOURCE_STYLE } from './trailsources.js';
import { DEFAULTS, makeCourse, encodeCourse, makePointIds, mgrs8, fmtLatLon } from './course.js';
import { createGridLayer } from './grid.js';
import { store } from './store.js';
import { makeBases } from './basemaps.js';
import { Dem } from './dem.js';
import { listCourses, getCourse, saveCourse, deleteCourse, duplicateCourse, describeCourse, newId } from './library.js';

// If an element is missing (for example a stale cached page), keep going
// instead of letting one null take every button down with it.
const stub = (id) => {
  console.warn('Missing element #' + id);
  return { style: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, select() {}, value: '', checked: false, innerHTML: '', textContent: '' };
};
const $ = (id) => document.getElementById(id) ?? stub(id);
const DRAFT_KEY = 'ln.setup.draft.v1';

function defaultSettings() {
  return {
    n: DEFAULTS.n, miles: DEFAULTS.targetMiles, spacing: DEFAULTS.minSpacing, radius: DEFAULTS.radius,
    limit: DEFAULTS.limitMin, need: DEFAULTS.need, endAtStart: DEFAULTS.endAtStart,
    useSlope: true, maxSlope: DEFAULTS.maxSlope,
    useTrails: true, trailMax: DEFAULTS.trailMax, offTrail: DEFAULTS.offTrailMin, edge: DEFAULTS.edgeBuffer,
  };
}

// ------------------------------------------------------------------ state ---
const S = {
  id: null, // id in My courses once the course has points
  name: '',
  boundary: null, // { rings:[[{lat,lon}]], holes:[[{lat,lon}]], label }
  start: null,
  points: [], // [{id,lat,lon}]
  settings: defaultSettings(),

  constraints: null, // parsed OSM data for the current boundary
  constraintsKey: '',
  dem: null,
  demKey: '',
  built: null, // last buildPool result
  warnings: {}, // point id -> text
};

const num = (id) => parseFloat($(id).value);
function readSettings() {
  const s = S.settings;
  s.n = Math.max(1, Math.min(12, Math.round(num('n')) || DEFAULTS.n));
  s.miles = Math.max(0.5, num('miles') || DEFAULTS.targetMiles);
  s.spacing = Math.max(50, num('spacing') || DEFAULTS.minSpacing);
  s.radius = Math.max(10, Math.min(100, num('radius') || DEFAULTS.radius));
  s.limit = Math.max(15, num('limit') || DEFAULTS.limitMin);
  s.need = Math.max(1, Math.min(s.n, Math.round(num('need')) || DEFAULTS.need));
  s.endAtStart = $('endAtStart').checked;
  s.useSlope = $('useSlope').checked;
  s.maxSlope = Math.max(5, Math.min(60, num('maxSlope') || DEFAULTS.maxSlope));
  s.useTrails = $('useTrails').checked;
  s.trailMax = Math.max(50, num('trailMax') || DEFAULTS.trailMax);
  s.offTrail = Math.max(0, isNaN(num('offTrail')) ? DEFAULTS.offTrailMin : num('offTrail'));
  s.edge = Math.max(0, isNaN(num('edge')) ? DEFAULTS.edgeBuffer : num('edge'));
  S.name = $('name').value.trim();
}
function writeSettings() {
  const s = S.settings;
  $('n').value = s.n; $('miles').value = s.miles; $('spacing').value = s.spacing; $('radius').value = s.radius;
  $('limit').value = s.limit; $('need').value = s.need; $('endAtStart').checked = s.endAtStart;
  $('useSlope').checked = s.useSlope; $('maxSlope').value = s.maxSlope;
  $('useTrails').checked = s.useTrails; $('trailMax').value = s.trailMax; $('offTrail').value = s.offTrail; $('edge').value = s.edge;
  $('name').value = S.name;
}

function saveDraft() {
  readSettings();
  store.set(DRAFT_KEY, { id: S.id, name: S.name, boundary: S.boundary, start: S.start, points: S.points, settings: S.settings });
  saveToLibrary();
}

// Every edit to a course that has points is saved into My courses.
function saveToLibrary() {
  if (!S.points.length || !S.start) return;
  if (!S.id) S.id = newId();
  const name = S.name || S.boundary?.label || 'Course';
  const ok = saveCourse({
    id: S.id, name, savedAt: Date.now(),
    data: { name, boundary: S.boundary, start: S.start, points: S.points, settings: S.settings },
  });
  if (!ok) status('Could not save this course. Browser storage is full. Delete an old course.', 'bad');
  renderLibrary();
}
function loadDraft() {
  const d = store.get(DRAFT_KEY);
  if (!d) return;
  S.id = d.id || null;
  S.name = d.name || '';
  S.boundary = d.boundary || null;
  S.start = d.start || null;
  S.points = d.points || [];
  Object.assign(S.settings, d.settings || {});
}

// -------------------------------------------------------------------- map ---
const map = L.map('map', { zoomControl: true, attributionControl: false }).setView([38.8685, -104.7518], 14);
L.control.attribution({ prefix: false }).addTo(map);
const bases = makeBases();
// Base map picker in the panel (the small layers button on the map still works too).
const baseSel = $('baseSel');
for (const name of Object.keys(bases)) baseSel.add(new Option(name, name));
let currentBase = store.get('ln.base');
if (!bases[currentBase]) currentBase = 'OpenTopoMap';
bases[currentBase].addTo(map);
baseSel.value = currentBase;
// OpenTopoMap and OpenStreetMap hatch military land in red, which hides the terrain. Clean it off by default.
$('hideHatch').checked = store.get('ln.hideHatch', true);
const showHatchState = () => {
  const st = L.TileLayer.hatchState;
  $('hatchStatus').textContent = !$('hideHatch').checked ? '' : st === 'working' ? 'Hatch filter is working.' : st === 'blocked' ? 'The map server does not allow the hatch filter, so tiles show as they are. Try the Clean terrain base map.' : '';
};
document.addEventListener('hatchstate', showHatchState);
$('hideHatch').onchange = () => {
  showHatchState();
  store.set('ln.hideHatch', $('hideHatch').checked);
  for (const name of ['OpenTopoMap', 'OpenStreetMap']) {
    bases[name].options.hideHatch = $('hideHatch').checked;
    if (map.hasLayer(bases[name])) bases[name].redraw();
  }
};
baseSel.onchange = () => {
  map.removeLayer(bases[currentBase]);
  currentBase = baseSel.value;
  bases[currentBase].addTo(map).bringToBack();
  store.set('ln.base', currentBase);
};

const gridLayer = createGridLayer(map);
const boundaryLayer = L.layerGroup().addTo(map);
const exclLayer = L.layerGroup();
const trailLayer = L.layerGroup();
const courseLayer = L.layerGroup().addTo(map);
const drawLayer = L.layerGroup().addTo(map);
L.control.layers(bases, { 'MGRS grid': gridLayer, 'Course points': courseLayer }, { collapsed: true }).addTo(map);
map.on('baselayerchange', (e) => { currentBase = e.name; baseSel.value = e.name; store.set('ln.base', e.name); });
L.control.scale({ imperial: true, metric: true }).addTo(map);

// Phone layout: the map shrinks when you scroll the options so they get the screen,
// and grows while you're tapping on it.
const mainEl = document.querySelector('.setup-main');
const panelEl = document.querySelector('.panel');
let mapState = 'normal'; // 'normal' | 'compact' | 'full'
let mapPinned = false; // user chose a size with the handle; stop auto-resizing
function setMapState(st) {
  if (st === mapState) return;
  mapState = st;
  mainEl.classList.toggle('map-compact', st === 'compact');
  mainEl.classList.toggle('map-full', st === 'full');
  setTimeout(() => map.invalidateSize(), 300);
}
panelEl.addEventListener('scroll', () => {
  if (mapPinned || tapMode) return;
  if (panelEl.scrollTop > 60 && mapState === 'normal') setMapState('compact');
  else if (panelEl.scrollTop <= 0 && mapState === 'compact') setMapState('normal');
}, { passive: true });
$('mapToggle').onclick = () => {
  mapPinned = true;
  setMapState(mapState === 'full' ? 'compact' : 'full');
  if (mapState === 'full') panelEl.scrollTop = 0;
};

// ----------------------------------------------------------- helpers/UI ---
function status(msg, kind = '') {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status small ' + kind;
}
let hintTimer;
function hint(msg) {
  const h = $('hint');
  clearTimeout(hintTimer);
  if (!msg) return h.classList.add('hidden');
  h.textContent = msg;
  h.classList.remove('hidden');
}
const ringXY = (ring, proj) => ring.map((p) => proj.toXY(p.lat, p.lon));
function boundaryContains(lat, lon) {
  if (!S.boundary) return true;
  const proj = makeProjection(S.boundary.rings[0][0]);
  const [x, y] = proj.toXY(lat, lon);
  return S.boundary.rings.some((r) => pointInRing(x, y, ringXY(r, proj)));
}

// ------------------------------------------------------------- boundary ---
function setBoundary(b, { fit = true } = {}) {
  S.boundary = b;
  S.constraints = null;
  S.constraintsKey = '';
  S.dem = null;
  S.demKey = '';
  S.built = null;
  renderBoundary(fit);
  saveDraft();
}
function renderBoundary(fit) {
  boundaryLayer.clearLayers();
  const info = $('boundaryInfo');
  if (!S.boundary) {
    info.textContent = 'No area yet.';
    return;
  }
  const style = { color: '#1f6b2e', weight: 3, fillColor: '#3f4a1f', fillOpacity: 0.06, interactive: false };
  for (const r of S.boundary.rings) L.polygon(r.map((p) => [p.lat, p.lon]), style).addTo(boundaryLayer);
  for (const h of S.boundary.holes ?? []) L.polygon(h.map((p) => [p.lat, p.lon]), { ...style, color: '#a4161a', dashArray: '4 4', fillOpacity: 0.15 }).addTo(boundaryLayer);
  const bb = bboxOfLL(S.boundary.rings.flat());
  const proj = makeProjection({ lat: (bb[0] + bb[2]) / 2, lon: (bb[1] + bb[3]) / 2 });
  const w = Math.abs(proj.toXY(bb[0], bb[3])[0] - proj.toXY(bb[0], bb[1])[0]);
  const h = Math.abs(proj.toXY(bb[2], bb[1])[1] - proj.toXY(bb[0], bb[1])[1]);
  info.textContent = `${S.boundary.label || 'Custom area'}: about ${(w / 1000).toFixed(1)} by ${(h / 1000).toFixed(1)} km`;
  if (fit) map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: [20, 20] });
}

let drawing = null; // {pts:[], markers:[]}
let tapMode = null; // 'start' | 'draw'
function setMode(mode) {
  tapMode = mode;
  $('startBtn').classList.toggle('on', mode === 'start');
  $('startBtn').textContent = mode === 'start' ? 'Tap the map' : 'Set start';
  $('drawBtn').classList.toggle('on', mode === 'draw');
  $('drawBtn').textContent = mode === 'draw' ? 'Finish area' : 'Draw area';
  map.getContainer().style.cursor = mode ? 'crosshair' : '';
  $('drawTools').classList.toggle('hidden', mode !== 'draw');
  if (mode) { mapPinned = false; setMapState('full'); } else if (mapState === 'full' && !mapPinned) setMapState('normal');
  hint(mode === 'start' ? 'Tap the map to set the start' : mode === 'draw' ? 'Tap to add corners, then tap Finish' : '');
}
// Once a boundary exists, go straight to "tap to place the start" (if none yet).
function afterBoundary() {
  if (S.start) { setMode(null); return; }
  panelEl.scrollTop = 0;
  setMode('start');
}
function finishDraw() {
  if (drawing && drawing.pts.length >= 3) {
    setBoundary({ rings: [drawing.pts.slice()], holes: [], label: 'Drawn area' }, { fit: false });
    afterBoundary();
    drawLayer.clearLayers();
    drawing = null;
    return;
  } else if (drawing && drawing.pts.length) {
    status('Need at least 3 corners.', 'warn');
  }
  drawLayer.clearLayers();
  drawing = null;
  setMode(null);
}
$('drawBtn').onclick = () => {
  if (tapMode === 'draw') return finishDraw();
  setMode('draw');
  drawing = { pts: [] };
  drawLayer.clearLayers();
};
$('startBtn').onclick = () => setMode(tapMode === 'start' ? null : 'start');
// Area from MGRS grid squares, for example EC1683 to EC1979.
function boxFromInputs() {
  const c = map.getCenter();
  const gz = toMGRS(c.lat, c.lng, 0).split(' ')[0]; // like "13S" for the zone of the map view
  const defaults = { zone: parseInt(gz, 10), band: gz.slice(-1) };
  const a = $('sqA').value.trim(), b = $('sqB').value.trim() || a;
  if (!a) throw new Error('Type a grid square first.');
  const box = boxFromSquares(window.proj4, a, b, defaults);
  setBoundary({ rings: [box.ring], holes: [], label: `Grid squares ${box.label}` });
  return box;
}
$('sqGo').onclick = () => {
  try {
    const box = boxFromInputs();
    status(`Area set: ${(box.widthM / 1000).toFixed(0)} by ${(box.heightM / 1000).toFixed(0)} km.`, 'ok');
    afterBoundary();
  } catch (e) {
    status(e.message, 'bad');
  }
};
// Detailed map of the squares: crisp terrain, contours, every trail source and the MGRS grid. No course needed.
$('sqView').onclick = () => {
  try {
    const box = boxFromInputs();
    cancelDraw();
    setMode(null);
    baseSel.value = 'Clean terrain (hillshade only)';
    baseSel.onchange();
    $('ovContours').checked = true;
    $('ovInterval').value = '10m';
    $('ovTrails').checked = true;
    $('ovMore').checked = true;
    if (!map.hasLayer(gridLayer)) gridLayer.addTo(map);
    refreshOverlays();
    setMapState('full');
    status(`Showing ${box.label}, ${(box.widthM / 1000).toFixed(0)} by ${(box.heightM / 1000).toFixed(0)} km. Use Print 1:25,000 map in Share for paper.`, 'ok');
  } catch (e) {
    status(e.message, 'bad');
  }
};
$('clearBoundary').onclick = () => { drawLayer.clearLayers(); drawing = null; setMode(null); setBoundary(null); };
$('viewBoxBtn').onclick = () => {
  const b = map.getBounds().pad(-0.1);
  const ring = [b.getSouthWest(), b.getSouthEast(), b.getNorthEast(), b.getNorthWest()].map((p) => ({ lat: p.lat, lon: p.lng }));
  setBoundary({ rings: [ring], holes: [], label: 'Map view' }, { fit: false });
  afterBoundary();
};

map.on('click', (e) => {
  if (tapMode === 'start') {
    S.start = snapToMGRS({ lat: e.latlng.lat, lon: e.latlng.lng });
    setMode(null);
    S.built = null;
    renderAll();
    saveDraft();
  } else if (tapMode === 'draw') {
    drawing.pts.push({ lat: e.latlng.lat, lon: e.latlng.lng });
    drawLayer.clearLayers();
    L.polyline(drawing.pts.map((p) => [p.lat, p.lon]), { color: '#2f3a14', weight: 3 }).addTo(drawLayer);
    drawing.pts.forEach((p) => L.circleMarker([p.lat, p.lon], { radius: 5, color: '#2f3a14', fillOpacity: 1 }).addTo(drawLayer));
  }
});

// ------------------------------------------------------------ My courses ---
function renderLibrary() {
  const box = $('libList');
  const all = listCourses();
  $('libEmpty').classList.toggle('hidden', all.length > 0);
  if (!box.appendChild) return;
  box.innerHTML = '';
  for (const c of all) {
    const row = document.createElement('div');
    row.className = 'pt-row';
    row.style.gridTemplateColumns = '1fr auto';
    const current = c.id === S.id;
    row.innerHTML = `<div class="pt-main"><div class="m">${escHtml(c.name)}</div>
      <div class="small muted">${describeCourse(c)}${current ? ', editing now' : ''}</div></div>
      <div class="pt-actions"><button class="small" data-act="open">${current ? 'Reload' : 'Open'}</button>
      <button class="small" data-act="copy">Copy</button>
      <button class="small danger" data-act="del">Delete</button></div>`;
    row.querySelector('[data-act=open]').onclick = () => openCourse(c.id);
    row.querySelector('[data-act=copy]').onclick = () => { const cp = duplicateCourse(c.id); renderLibrary(); if (cp) status(`Copied as ${cp.name}.`, 'ok'); };
    row.querySelector('[data-act=del]').onclick = () => {
      if (!confirm(`Delete ${c.name}?`)) return;
      deleteCourse(c.id);
      if (S.id === c.id) S.id = null;
      saveDraftOnly();
      renderLibrary();
    };
    box.append(row);
  }
}
const escHtml = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
function saveDraftOnly() {
  readSettings();
  store.set(DRAFT_KEY, { id: S.id, name: S.name, boundary: S.boundary, start: S.start, points: S.points, settings: S.settings });
}

function openCourse(id) {
  const c = getCourse(id);
  if (!c) return status('That course is gone.', 'warn');
  if (!S.id && (S.boundary || S.start) && !S.points.length && !confirm('Replace what is on the screen?')) return;
  cancelDraw();
  const d = c.data;
  Object.assign(S, {
    id: c.id, name: d.name || c.name, boundary: d.boundary || null, start: d.start || null,
    points: d.points || [], settings: { ...defaultSettings(), ...(d.settings || {}) },
    constraints: null, constraintsKey: '', dem: null, demKey: '', built: null, warnings: {},
  });
  writeSettings();
  $('boundaryRes').innerHTML = '';
  $('placeRes').innerHTML = '';
  renderAll();
  updateLink();
  saveDraftOnly();
  renderLibrary();
  if (S.boundary) {
    const bb = bboxOfLL(S.boundary.rings.flat());
    map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: [20, 20] });
  } else if (S.start) map.setView([S.start.lat, S.start.lon], 14);
  status(`Opened ${c.name}. Edits save automatically.`, 'ok');
  $('libBox').open = false;
  panelEl.scrollTop = 0;
}

// ----------------------------------------------------------- map layers ---
// Contours (built from elevation tiles) and trails (OpenStreetMap) for whatever the map shows.
const contourLayer = L.layerGroup().addTo(map);
const trailOverlay = L.layerGroup().addTo(map);
let ov = { bbox: null, dem: null, trails: null, extra: null, lines: null, lineKey: '' };
let ovToken = 0;
let ovTimer = null;
const ovPrefs = store.get('ln.overlays', { contours: false, trails: false, interval: '10m', more: true });
$('ovContours').checked = ovPrefs.contours;
$('ovTrails').checked = ovPrefs.trails;
$('ovMore').checked = ovPrefs.more ?? true;
$('ovInterval').value = ovPrefs.interval;
const ovStatus = (t) => { $('ovStatus').textContent = t; };
const insideBox = (box, b) => box && b.getSouth() >= box[0] && b.getWest() >= box[1] && b.getNorth() <= box[2] && b.getEast() <= box[3];

async function refreshOverlays() {
  const wantC = $('ovContours').checked, wantT = $('ovTrails').checked;
  const wantMore = wantT && $('ovMore').checked;
  store.set('ln.overlays', { contours: wantC, trails: wantT, interval: $('ovInterval').value, more: $('ovMore').checked });
  contourLayer.clearLayers();
  trailOverlay.clearLayers();
  if (!wantC && !wantT) return ovStatus('Zoom in to a few kilometers to use these.');
  const view = map.getBounds();
  const spanKm = (view.getNorth() - view.getSouth()) * 111;
  if (map.getZoom() < 12 || spanKm > 30) return ovStatus('Zoom in more to load contours and trails.');
  const token = ++ovToken;
  try {
    if (!insideBox(ov.bbox, view) || (wantC && !ov.dem) || (wantT && !ov.trails) || (wantMore && !ov.extra)) {
      const p = view.pad(0.3);
      const box = [p.getSouth(), p.getWest(), p.getNorth(), p.getEast()];
      const fresh = !insideBox(ov.bbox, view);
      if (fresh) ov = { bbox: box, dem: null, trails: null, extra: null, lines: null, lineKey: '' };
      const use = fresh ? box : ov.bbox;
      ovStatus('Loading map layers…');
      const jobs = [];
      if (wantC && !ov.dem) jobs.push(Dem.load(use, { maxZoom: 15, maxTiles: 40 }).then((d) => { ov.dem = d; }));
      if (wantT && !ov.trails) jobs.push(fetchTrails(use).then((t) => { ov.trails = t; }));
      if (wantMore && !ov.extra) jobs.push(fetchExtraTrails(use).then((x) => { ov.extra = x; }));
      await Promise.all(jobs);
      if (token !== ovToken) return;
    }
    const notes = [];
    if (wantC && ov.dem) {
      const spec = INTERVALS[$('ovInterval').value];
      const key = $('ovInterval').value;
      if (!ov.lines || ov.lineKey !== key) {
        const spanM = Math.max(ov.bbox[2] - ov.bbox[0], 0.001) * 111195;
        ov.lines = contoursFromElevation((la, lo) => ov.dem.elevation(la, lo), ov.bbox, { intervalM: spec.intervalM, stepM: Math.max(10, spanM / 700) });
        ov.lineKey = key;
      }
      for (const l of ov.lines) {
        L.polyline(l.pts, { color: '#8b5a2b', weight: l.index ? 1.8 : 0.9, opacity: 0.9, interactive: false }).addTo(contourLayer);
        if (l.index && l.pts.length > 30) {
          const m = l.pts[Math.floor(l.pts.length / 2)];
          L.marker(m, { interactive: false, icon: L.divIcon({ className: 'contour-lbl', html: levelLabel(l.level, spec.unit), iconSize: [0, 0] }) }).addTo(contourLayer);
        }
      }
      notes.push(`${spec.label} contours`);
    }
    if (wantT && ov.trails) {
      for (const t of ov.trails) {
        const st = TRAIL_STYLE[t.kind];
        L.polyline(t.pts.map((p) => [p.lat, p.lon]), { color: st.color, weight: st.weight, dashArray: st.dashArray, opacity: 0.95, interactive: false }).addTo(trailOverlay);
      }
      notes.push(`OpenStreetMap ${ov.trails.length}`);
    }
    if (wantMore && ov.extra) {
      for (const [key, list] of Object.entries(ov.extra.lines)) {
        const st = SOURCE_STYLE[key];
        for (const t of list) L.polyline(t.pts.map((p) => [p.lat, p.lon]), { color: st.color, weight: st.weight, dashArray: st.dashArray, opacity: 0.95, interactive: false }).addTo(trailOverlay);
      }
      notes.push(summarize(ov.extra));
    }
    ovStatus(notes.length ? `Showing ${notes.join('. ')}.` : '');
  } catch (e) {
    if (token === ovToken) ovStatus(`Could not load layers: ${e.message}`);
  }
}
for (const id of ['ovContours', 'ovTrails', 'ovMore', 'ovInterval']) $(id).addEventListener('change', refreshOverlays);
map.on('moveend', () => {
  if (!$('ovContours').checked && !$('ovTrails').checked) return;
  clearTimeout(ovTimer);
  ovTimer = setTimeout(refreshOverlays, 700);
});
if (ovPrefs.contours || ovPrefs.trails) setTimeout(refreshOverlays, 300);

// ------------------------------------------------------------ private map ---
// A georeferenced PDF kept only in this browser (IndexedDB). It is drawn over the base map.
const pm = { id: null, layer: null };
const fmtMB = (b) => `${(b / 1048576).toFixed(1)} MB`;
async function renderPrivateList() {
  const box = $('pmList');
  if (!box.appendChild) return;
  const maps = await listMaps().catch(() => []);
  box.innerHTML = '';
  for (const rec of maps) {
    const row = document.createElement('div');
    row.className = 'pt-row';
    row.style.gridTemplateColumns = '1fr auto';
    const on = pm.id === rec.id;
    row.innerHTML = `<div class="pt-main"><div class="m">${escHtml(rec.name)}</div><div class="small muted">${fmtMB(rec.size)}, on this device only</div></div>
      <div class="pt-actions"><button class="small ${on ? 'on' : ''}" data-act="show">${on ? 'Hide' : 'Show'}</button>
      <button class="small" data-act="zoom">Zoom</button><button class="small danger" data-act="del">Remove</button></div>`;
    row.querySelector('[data-act=show]').onclick = () => (on ? hidePrivate() : showPrivate(rec.id, true));
    row.querySelector('[data-act=zoom]').onclick = () => map.fitBounds([[rec.bounds[0], rec.bounds[1]], [rec.bounds[2], rec.bounds[3]]]);
    row.querySelector('[data-act=del]').onclick = async () => {
      if (!confirm(`Remove ${rec.name} from this device?`)) return;
      if (pm.id === rec.id) hidePrivate();
      await deleteMap(rec.id);
      renderPrivateList();
    };
    box.append(row);
  }
}
function hidePrivate() {
  if (pm.layer) map.removeLayer(pm.layer);
  pm.layer = null;
  pm.id = null;
  store.set('ln.privateShow', null);
  renderPrivateList();
}
async function showPrivate(id, zoom = false) {
  const rec = (await listMaps()).find((m) => m.id === id);
  if (!rec) return;
  if (pm.layer) map.removeLayer(pm.layer);
  pm.layer = createPrivateLayer(L, window.proj4, rec, { opacity: parseInt($('pmOpacity').value, 10) / 100 });
  pm.layer.addTo(map);
  pm.id = id;
  store.set('ln.privateShow', id);
  if (zoom) map.fitBounds([[rec.bounds[0], rec.bounds[1]], [rec.bounds[2], rec.bounds[3]]]);
  renderPrivateList();
}
$('pmOpacity').oninput = () => pm.layer?.setOpacity(parseInt($('pmOpacity').value, 10) / 100);
$('pmFile').onchange = async () => {
  const file = $('pmFile').files[0];
  if (!file) return;
  const bar = $('pmBar'), msg = $('pmMsg');
  bar.classList.remove('hidden');
  $('pmFile').disabled = true;
  try {
    navigator.storage?.persist?.();
    const rec = await importPdf(file, window.proj4, {
      onProgress: (n, total, text) => { bar.firstElementChild.style.width = `${(100 * n) / total}%`; msg.textContent = text; },
    });
    msg.textContent = `Added ${rec.name}. It is stored on this device only.`;
    await showPrivate(rec.id, true);
  } catch (e) {
    msg.textContent = `Could not add the map: ${e.message}`;
  } finally {
    bar.classList.add('hidden');
    $('pmFile').disabled = false;
    $('pmFile').value = '';
  }
};

// ------------------------------------------------------- clear / restart ---
function cancelDraw() {
  drawLayer.clearLayers();
  drawing = null;
  setMode(null);
}
$('undoCorner').onclick = () => {
  if (!drawing) return;
  drawing.pts.pop();
  drawLayer.clearLayers();
  if (drawing.pts.length) {
    L.polyline(drawing.pts.map((p) => [p.lat, p.lon]), { color: '#2f3a14', weight: 3 }).addTo(drawLayer);
    drawing.pts.forEach((p) => L.circleMarker([p.lat, p.lon], { radius: 5, color: '#2f3a14', fillOpacity: 1 }).addTo(drawLayer));
  }
};
$('cancelDraw').onclick = cancelDraw;

function clearPoints(msg = 'Points cleared.') {
  S.points = [];
  S.warnings = {};
  renderAll();
  saveDraft();
  updateLink();
  status(msg, 'ok');
}
$('clearPts').onclick = () => {
  if (!S.points.length) return status('No points to clear.');
  clearPoints();
};
$('clearStart').onclick = () => {
  S.start = null;
  S.built = null;
  S.points = [];
  S.warnings = {};
  renderAll();
  saveDraft();
  updateLink();
  status('Start point and points cleared.', 'ok');
};
$('startOver').onclick = () => {
  if ((S.boundary || S.start || S.points.length) && !confirm('Start over? This clears the area, start, points and settings.')) return;
  cancelDraw();
  store.del(DRAFT_KEY);
  Object.assign(S, {
    id: null, name: '', boundary: null, start: null, points: [], settings: defaultSettings(),
    constraints: null, constraintsKey: '', dem: null, demKey: '', built: null, warnings: {},
  });
  writeSettings();
  $('placeQ').value = '';
  $('placeRes').innerHTML = '';
  $('boundaryRes').innerHTML = '';
  $('showExcl').checked = false;
  $('showTrails').checked = false;
  renderAll();
  updateLink();
  status('Cleared.', 'ok');
};

// place search
$('placeGo').onclick = async () => {
  const q = $('placeQ').value.trim();
  if (!q) return;
  const box = $('placeRes');
  box.textContent = 'Searching…';
  try {
    const res = await searchPlace(q);
    box.innerHTML = '';
    if (!res.length) box.textContent = 'No matches.';
    for (const r of res) {
      const b = document.createElement('button');
      b.className = 'small';
      b.style.justifyContent = 'flex-start';
      b.textContent = r.name;
      b.onclick = () => {
        if (r.bbox) map.fitBounds([[r.bbox[0], r.bbox[2]], [r.bbox[1], r.bbox[3]]]);
        else map.setView([r.lat, r.lon], 14);
        box.innerHTML = '';
      };
      box.append(b);
    }
  } catch (e) {
    box.textContent = e.message;
  }
};
$('placeQ').addEventListener('keydown', (e) => e.key === 'Enter' && $('placeGo').click());

// boundaries from OSM
$('findParks').onclick = async () => {
  const box = $('boundaryRes');
  box.textContent = 'Searching…';
  const name = $('placeQ').value.trim();
  const b = map.getBounds();
  try {
    let res = await findBoundaries([b.getSouth(), b.getWest(), b.getNorth(), b.getEast()], name);
    if (!res.length && name) res = await findBoundaries([b.getSouth(), b.getWest(), b.getNorth(), b.getEast()], '');
    box.innerHTML = '';
    if (!res.length) {
      box.textContent = 'Nothing found in view. Zoom out a little, or draw a polygon.';
      return;
    }
    for (const c of res.slice(0, 12)) {
      const btn = document.createElement('button');
      btn.className = 'small';
      btn.style.justifyContent = 'flex-start';
      btn.style.textAlign = 'left';
      btn.textContent = c.name;
      btn.onclick = () => {
        setBoundary({ rings: c.rings, holes: c.holes, label: c.name });
        if (!$('name').value) $('name').value = c.name;
        box.innerHTML = '';
        afterBoundary();
      };
      box.append(btn);
    }
  } catch (e) {
    box.textContent = e.message;
  }
};

// --------------------------------------------------------------- course ---
function markerIcon(label, cls = '') {
  return L.divIcon({ className: '', html: `<div class="mk ${cls}">${label}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
}
function renderAll() {
  courseLayer.clearLayers();
  renderBoundary(false);
  if (S.start) {
    L.marker([S.start.lat, S.start.lon], { icon: markerIcon('S', 'start'), interactive: false }).addTo(courseLayer);
    $('startInfo').innerHTML = `<span class="coord">${mgrs8(S.start)}</span> · ${fmtLatLon(S.start)}`;
  } else $('startInfo').textContent = 'Not set.';
  $('clearStart').classList.toggle('hidden', !S.start);
  if (S.start && S.points.length && $('showRoute').checked) {
    const seq = [S.start, ...S.points, ...(S.settings.endAtStart ? [S.start] : [])];
    L.polyline(seq.map((p) => [p.lat, p.lon]), { color: '#1c2410', weight: 2.5, dashArray: '7 6', interactive: false }).addTo(courseLayer);
  }
  S.points.forEach((p, i) => {
    const m = L.marker([p.lat, p.lon], { icon: markerIcon('P' + (i + 1), S.warnings[p.id] ? 'bad' : ''), draggable: true, title: p.id }).addTo(courseLayer);
    m.bindTooltip(`${p.id} · ${mgrs8(p)}`, { direction: 'top', offset: [0, -14] });
    m.on('dragend', () => onDrag(i, m.getLatLng()));
  });
  renderPointList();
  renderTotal();
  const fillTrails = $('showTrails').checked, fillExcl = $('showExcl').checked;
  exclLayer.clearLayers(); trailLayer.clearLayers();
  if (S.constraints) {
    if (fillExcl) {
      for (const a of S.constraints.avoidAreas) L.polygon(a.ring.map((p) => [p.lat, p.lon]), { color: '#a4161a', weight: 1, fillOpacity: 0.3, interactive: false }).addTo(exclLayer);
      for (const l of S.constraints.avoidLines) L.polyline(l.pts.map((p) => [p.lat, p.lon]), { color: '#a4161a', weight: 2, opacity: 0.7, interactive: false }).addTo(exclLayer);
    }
    if (fillTrails) for (const t of S.constraints.trails) L.polyline(t.pts.map((p) => [p.lat, p.lon]), { color: '#0b5d8a', weight: 2, opacity: 0.8, interactive: false }).addTo(trailLayer);
  }
  if (fillExcl) exclLayer.addTo(map); else exclLayer.remove();
  if (fillTrails) trailLayer.addTo(map); else trailLayer.remove();
}
$('showExcl').onchange = $('showTrails').onchange = $('showRoute').onchange = renderAll;

function renderTotal() {
  const el = $('total');
  if (!S.start || !S.points.length) return el.classList.add('hidden');
  const total = courseLength(S.start, S.points, S.settings.endAtStart);
  const target = milesToM(S.settings.miles);
  const diff = ((total - target) / target) * 100;
  el.classList.remove('hidden', 'warn', 'ok');
  el.classList.add(Math.abs(diff) <= 10 ? 'ok' : 'warn');
  el.innerHTML = `<b>${mToMiles(total).toFixed(2)} miles in a straight line</b><br>
    Target ${S.settings.miles} miles, ${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%. Walking will be about ${(mToMiles(total) * 1.3).toFixed(1)} miles.`;
}

function renderPointList() {
  const box = $('pts');
  box.innerHTML = '';
  S.points.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'pt-row' + (S.warnings[p.id] ? ' warn' : '');
    row.innerHTML = `<div class="pt-badge">P${i + 1}</div>
      <div class="pt-main"><div class="m coord">${mgrs8(p)}</div>
      <div class="small muted">${p.id} · ${fmtLatLon(p)}${terrainText(p)}</div>
      ${S.warnings[p.id] ? `<div class="small" style="color:var(--warn);font-weight:700">⚠ ${S.warnings[p.id]}</div>` : ''}</div>
      <div class="pt-actions"><button class="small icon" title="Regenerate this point" data-act="regen">↻</button><button class="small icon danger" title="Delete this point" data-act="del">✕</button></div>`;
    row.querySelector('[data-act=regen]').onclick = () => regen(i);
    row.querySelector('[data-act=del]').onclick = () => del(i);
    row.querySelector('.pt-main').onclick = () => map.panTo([p.lat, p.lon]);
    box.append(row);
  });
}

function terrainText(p) {
  if (!S.dem) return '';
  const el = S.dem.elevation(p.lat, p.lon);
  const sl = S.dem.slope(p.lat, p.lon);
  if (Number.isNaN(el)) return '';
  return `<br>${Math.round(el * 3.28084).toLocaleString()} ft${sl != null ? `, slope ${sl.toFixed(0)}°` : ''}`;
}

function validatePoints() {
  S.warnings = {};
  const sp = S.settings.spacing;
  S.points.forEach((p, i) => {
    const why = [];
    if (S.built) {
      const r = S.built.check(p.lat, p.lon);
      if (r) why.push(r === 'steep ground' ? 'steep ground' : r === 'outside' ? 'outside the area' : r === 'edge' ? 'too close to the edge' : `too close to ${r}`);
    } else if (!boundaryContains(p.lat, p.lon)) why.push('outside the area');
    if (S.start && haversine(p, S.start) < sp) why.push('closer than min spacing to start');
    S.points.forEach((q, j) => { if (j !== i && haversine(p, q) < sp) why.push(`closer than min spacing to P${j + 1}`); });
    if (why.length) S.warnings[p.id] = [...new Set(why)].join('; ');
  });
}

function onDrag(i, ll) {
  S.points[i] = { ...S.points[i], ...snapToMGRS({ lat: ll.lat, lon: ll.lng }) };
  readSettings();
  ensureBuilt();
  validatePoints();
  renderAll();
  saveDraft();
  updateLink();
}
function del(i) {
  S.points.splice(i, 1);
  S.settings.n = S.points.length;
  $('n').value = S.points.length;
  S.settings.need = Math.min(S.settings.need, Math.max(1, S.points.length));
  $('need').value = S.settings.need;
  validatePoints();
  renderAll();
  saveDraft();
  updateLink();
}

// Fetch (and cache) OSM data for the boundary; build the sampling pool.
function boundaryKey() {
  return JSON.stringify(S.boundary?.rings?.[0]?.slice(0, 3)) + (S.boundary?.rings?.length ?? 0);
}
/** Status line that counts the seconds, so a slow server is visible instead of looking frozen. */
function tickStatus(text) {
  const t0 = Date.now();
  const show = () => status(`${text}… ${Math.round((Date.now() - t0) / 1000)} s`);
  show();
  const iv = setInterval(show, 1000);
  return { stop: () => clearInterval(iv) };
}

async function loadConstraints() {
  const key = boundaryKey();
  if (S.constraints && S.constraintsKey === key) return true;
  const bb = bboxOfLL(S.boundary.rings.flat(), 0.002);
  const approxKm2 = ((bb[2] - bb[0]) * 111) * ((bb[3] - bb[1]) * 111 * Math.cos((bb[0] * Math.PI) / 180));
  if (approxKm2 > 400 && !confirm(`That area is about ${Math.round(approxKm2)} square km. Loading map data may be slow or fail. Continue?\n\nTip: draw a smaller area inside it.`)) return false;
  const ticker = tickStatus('Loading map data');
  const ctl = new AbortController();
  $('stopLoad').classList.remove('hidden');
  $('stopLoad').onclick = () => ctl.abort();
  try {
    // OpenStreetMap can be thin on military land, so government trails also count as reachable ground.
    // They load alongside, and generation never waits more than 25 s for them.
    const extraP = $('ovMore').checked
      ? Promise.race([fetchExtraTrails(bb).catch(() => null), new Promise((r) => setTimeout(() => r(null), 25000))])
      : Promise.resolve(null);
    S.constraints = await fetchConstraints(bb, { signal: ctl.signal });
    const extra = await Promise.race([extraP, new Promise((r) => ctl.signal.addEventListener('abort', () => r(null)))]);
    if (extra) for (const list of Object.values(extra.lines)) for (const t of list) S.constraints.trails.push({ pts: t.pts });
    S.constraintsKey = key;
    ticker.stop();
    $('stopLoad').classList.add('hidden');
    status(`Map data loaded. ${S.constraints.trails.length} trails and roads, ${S.constraints.avoidAreas.length} avoided areas.`, 'ok');
    return true;
  } catch (e) {
    S.constraints = null;
    ticker.stop();
    if (ctl.signal.aborted) {
      // the user chose to stop waiting
      S.constraints = { avoidAreas: [], avoidLines: [], trails: [], counts: {}, empty: true };
      S.constraintsKey = '';
      return true;
    }
    if (confirm(`Could not load map data: ${e.message}\n\nGenerate using only the area? Points will not be checked for water, buildings, cliffs or trails.`)) {
      S.constraints = { avoidAreas: [], avoidLines: [], trails: [], counts: {}, empty: true };
      S.constraintsKey = '';
      return true;
    }
    return false;
  }
}
async function loadDem() {
  const key = boundaryKey();
  if (S.dem && S.demKey === key) return true;
  const bb = bboxOfLL(S.boundary.rings.flat(), 0.002);
  const ticker = tickStatus('Loading elevation data');
  try {
    S.dem = await Dem.load(bb);
    S.demKey = key;
    ticker.stop();
    return true;
  } catch (e) {
    ticker.stop();
    S.dem = null;
    return confirm(`Could not load elevation data: ${e.message}\n\nGenerate without the slope filter? Points may land on steep ground.`);
  }
}
function ensureBuilt(seed = (Math.random() * 2 ** 32) >>> 0) {
  if (!S.boundary || !S.start) return null;
  const s = S.settings;
  const c = S.constraints ?? { avoidAreas: [], avoidLines: [], trails: [] };
  const rng = mulberry32(seed);
  const rings = S.boundary.rings;
  const holes = (S.boundary.holes ?? []).map((ring) => ({ ring, buffer: 10, kind: 'inholding' }));
  S.built = buildPool({
    boundary: { rings },
    start: S.start,
    constraints: { ...c, avoidAreas: [...c.avoidAreas, ...holes] },
    opts: {
      edgeBuffer: s.edge, rng,
      maxSlope: s.useSlope && S.dem ? s.maxSlope : null,
      slopeFn: S.dem ? (lat, lon) => S.dem.maxSlope(lat, lon) : null,
      maxTrailDist: s.useTrails ? s.trailMax : null,
      minTrailDist: s.useTrails ? s.offTrail : 0,
    },
  });
  S.built.rng = rng;
  return S.built;
}

$('genBtn').onclick = async () => {
  readSettings();
  if (!S.boundary) return status('Set an area first.', 'warn');
  if (!S.start) return status('Set a start point first.', 'warn');
  $('genBtn').disabled = true;
  try {
    if (!(await loadConstraints())) return status('Cancelled.', 'warn');
    if (S.settings.useSlope && !(await loadDem())) return status('Cancelled.', 'warn');
    const built = ensureBuilt();
    await new Promise((r) => setTimeout(r, 20)); // let the status paint
    const s = S.settings;
    if (!built.pool.length) {
      const why = Object.entries(built.stats.rejected).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ');
      return status(`No valid ground found. Rejected: ${why}. Loosen the terrain filters or use a bigger area.`, 'bad');
    }
    const r = generateCourse({
      pool: built.pool, proj: built.proj, start: S.start, n: s.n, targetM: milesToM(s.miles),
      minSpacing: s.spacing, endAtStart: s.endAtStart, rng: built.rng,
    });
    if (!r.points.length) return status(r.reason, 'bad');
    const ids = makePointIds(r.points.length);
    S.points = r.points.map((p, i) => ({ id: ids[i], lat: p.lat, lon: p.lon }));
    validatePoints();
    renderAll();
    saveDraft();
    updateLink();
    const kept = built.stats.kept, grid = built.stats.grid;
    status(
      (r.ok ? '' : `Could not reach the target distance here. Best was ${(r.error * 100).toFixed(0)}% off. Try a bigger area or a shorter distance. `) +
        `${kept} of ${grid} sampled spots were usable ground.` +
        (S.constraints?.empty ? ' Made without map data, so points were not checked for water, buildings or cliffs. Look them over on the map.' : ''),
      r.ok ? 'ok' : 'warn',
    );
    const fit = L.latLngBounds([...S.points, S.start].map((p) => [p.lat, p.lon]));
    map.fitBounds(fit, { padding: [40, 40] });
  } finally {
    $('genBtn').disabled = false;
    $('stopLoad').classList.add('hidden');
  }
};

function regen(i) {
  readSettings();
  const built = S.built ?? ensureBuilt();
  if (!built) return status('Set an area and start first.', 'warn');
  const np = regeneratePoint({
    pool: built.pool, proj: built.proj, start: S.start, points: S.points, index: i,
    targetM: milesToM(S.settings.miles), minSpacing: S.settings.spacing, endAtStart: S.settings.endAtStart, rng: built.rng,
  });
  if (!np) return status('No other spot fits for that point.', 'warn');
  S.points[i] = { ...S.points[i], ...np };
  validatePoints();
  renderAll();
  saveDraft();
  updateLink();
}
$('addPt').onclick = () => {
  readSettings();
  const built = S.built ?? ensureBuilt();
  if (!built) return status('Set an area and start first.', 'warn');
  const np = regeneratePoint({
    pool: built.pool, proj: built.proj, start: S.start, points: S.points, index: S.points.length,
    targetM: milesToM(S.settings.miles), minSpacing: S.settings.spacing, endAtStart: S.settings.endAtStart, rng: built.rng,
  });
  if (!np) return status('No spot left that fits.', 'warn');
  const existing = new Set(S.points.map((p) => p.id));
  let id;
  do { id = makePointIds(1)[0]; } while (existing.has(id));
  S.points.push({ id, ...np });
  S.settings.n = S.points.length;
  $('n').value = S.points.length;
  validatePoints();
  renderAll();
  saveDraft();
  updateLink();
};

// ---------------------------------------------------------- hand-over ---
function currentCourse() {
  readSettings();
  if (!S.start || !S.points.length) return null;
  const s = S.settings;
  return makeCourse({
    name: S.name || (S.boundary?.label ?? 'Course'),
    start: S.start, pts: S.points, ids: S.points.map((p) => p.id),
    radius: s.radius, limitMin: s.limit, endAtStart: s.endAtStart, need: s.need,
  });
}
function link(page) {
  const c = currentCourse();
  if (!c) return null;
  return new URL(page, location.href).href.replace(/[?#].*$/, '') + '#' + encodeCourse(c);
}
function updateLink() {
  $('linkOut').value = link('run.html') ?? '';
}
$('cardBtn').onclick = () => {
  const l = link('card.html');
  if (!l) return status('Generate a course first.', 'warn');
  window.open(l, '_blank');
};
$('copyLink').onclick = async () => {
  const l = link('run.html');
  if (!l) return status('Generate a course first.', 'warn');
  try { await navigator.clipboard.writeText(l); status('Course link copied.', 'ok'); }
  catch { $('linkOut').select(); status('Select and copy the link above.', 'warn'); }
};
$('shareLink').onclick = async () => {
  const l = link('run.html');
  if (!l) return status('Generate a course first.', 'warn');
  if (navigator.share) { try { await navigator.share({ title: 'Land nav course', url: l }); } catch { /* cancelled */ } }
  else $('copyLink').click();
};
$('linkOut').onclick = (e) => e.target.select();

// exact scale 1:25,000 print sheets (no course points)
$('printMap').onclick = () => {
  let bbox, rings = null;
  if (S.boundary) {
    bbox = bboxOfLL(S.boundary.rings.flat(), 0.002);
    rings = S.boundary.rings;
  } else if (S.start) {
    bbox = bboxOfLL([S.start], 0.015);
  } else {
    return status('Set an area or a start first.', 'warn');
  }
  readSettings();
  store.set('ln.printreq', { name: S.name || S.boundary?.label || 'Course area', bbox, rings });
  window.open('printmap.html', '_blank');
};

// ------------------------------------------------------------------ init ---
loadDraft();
writeSettings();
renderAll();
renderLibrary();
renderPrivateList();
if (store.get('ln.privateShow')) showPrivate(store.get('ln.privateShow')).catch(() => {});
if (listCourses().length) $('libBox').open = true;
updateLink();
if (S.boundary) {
  const bb = bboxOfLL(S.boundary.rings.flat());
  map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]]);
}
for (const id of ['n', 'miles', 'spacing', 'radius', 'limit', 'need', 'endAtStart', 'useSlope', 'maxSlope', 'useTrails', 'trailMax', 'offTrail', 'edge', 'name']) {
  $(id).addEventListener('change', () => { readSettings(); S.built = null; saveDraft(); renderTotal(); updateLink(); });
}
if (!S.boundary) status('Search a place, then tap Find park boundaries.');
