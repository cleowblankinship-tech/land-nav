// Builds exact-scale 1:25,000 sheets: grid, tiles, scale bar, calibration line.
// Course points are never drawn here.
import { toMGRS } from './geo.js';
import { Dem } from './dem.js';
import { contoursFromElevation, INTERVALS, levelLabel } from './contours.js';
import { fetchTrails } from './osm.js';
import { fetchExtraTrails, summarize } from './trailsources.js';
import { removeHatch } from './hatch.js';
import { store } from './store.js';
import {
  PAPER, M_PER_MM, makeUtm, frameSize, planSheets, tileLayer, enToMm, gridLines, convergence,
} from './print.js';

const $ = (id) => document.getElementById(id);
const BASES = {
  none: null,
  shade: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/${z}/${y}/${x}`,
  esri: (z, x, y) => `https://services.arcgisonline.com/ArcGIS/rest/services/USA_Topo_Maps/MapServer/tile/${z}/${y}/${x}`,
  otm: (z, x, y) => `https://a.tile.opentopomap.org/${z}/${x}/${y}.png`,
  usgs: (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/${z}/${y}/${x}`,
  img: (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`,
};
// highest zoom each map actually has; tiles above it are blank
const NATIVE_ZOOM = { shade: 16, otm: 16, esri: 15, usgs: 16, img: 16, none: 16 };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const req = store.get('ln.printreq');
const saved = store.get('ln.printopts', {});
$('paper').value = saved.paper ?? 'letter';
$('orient').value = saved.orient ?? 'portrait';
$('base').value = saved.base ?? 'otm';
$('decl').value = saved.decl ?? store.get('ln.decl', 7);
$('outline').checked = saved.outline ?? false;
$('contour').value = saved.contour ?? '10m';
$('trails').checked = saved.trails ?? true;
$('hide').checked = saved.hide ?? true;
$('more').checked = saved.more ?? true;

let renderToken = 0;
let dataCache = { key: '', lines: [], trails: [] };

/** Contours and trails for every sheet at once (one elevation load, one trail query). */
async function loadData(plan, utm, opts) {
  const wantC = opts.contour !== 'none', wantT = opts.trails;
  if (!wantC && !wantT) return { lines: [], trails: [], unit: 'm' };
  const lls = plan.sheets.flatMap((s) => [[0, 0], [s.Wm, 0], [0, s.Hm], [s.Wm, s.Hm]].map(([dx, dy]) => utm.inv(s.e0 + dx, s.n0 + dy)));
  const pad = 0.003;
  const bbox = [Math.min(...lls.map((p) => p.lat)) - pad, Math.min(...lls.map((p) => p.lon)) - pad, Math.max(...lls.map((p) => p.lat)) + pad, Math.max(...lls.map((p) => p.lon)) + pad];
  const wantMore = wantT && opts.more;
  const key = `${bbox.map((v) => v.toFixed(4)).join(',')}|${wantC ? opts.contour : '-'}|${wantT}|${wantMore}`;
  const spec = INTERVALS[opts.contour];
  if (dataCache.key !== key) {
    let lines = [], trails = [], extraNote = '';
    const errs = [];
    await Promise.all([
      wantC ? Dem.load(bbox, { maxZoom: 15, maxTiles: 80 }).then((dem) => {
        lines = contoursFromElevation((la, lo) => dem.elevation(la, lo), bbox, { intervalM: spec.intervalM, stepM: 10 });
      }).catch((e) => errs.push(`contours: ${e.message}`)) : null,
      wantT ? fetchTrails(bbox).then((t) => { trails = t; }).catch((e) => errs.push(`trails: ${e.message}`)) : null,
      wantMore ? fetchExtraTrails(bbox).then((x) => {
        for (const list of Object.values(x.lines)) trails = trails.concat(list.map((t) => ({ ...t, restricted: false })));
        extraNote = summarize(x);
      }).catch(() => {}) : null,
    ]);
    dataCache = { key, lines, trails, errs, extraNote };
  }
  return { lines: dataCache.lines, trails: dataCache.trails, unit: spec?.unit ?? 'm', errs: dataCache.errs ?? [], extraNote: dataCache.extraNote ?? '' };
}

async function render() {
  const opts = { paper: $('paper').value, orient: $('orient').value, base: $('base').value, decl: parseFloat($('decl').value) || 0, outline: $('outline').checked, contour: $('contour').value, trails: $('trails').checked, more: $('more').checked, hide: $('hide').checked };
  store.set('ln.printopts', opts);
  store.set('ln.decl', opts.decl);
  const root = $('sheets');
  if (!req) {
    $('msg').innerHTML = '<div class="banner warn">Open this from Build a course, after you pick an area or a start point.</div>';
    root.innerHTML = '';
    $('printBtn').disabled = true;
    return;
  }
  const f = frameSize(PAPER[opts.paper], opts.orient);
  const c = { lat: (req.bbox[0] + req.bbox[2]) / 2, lon: (req.bbox[1] + req.bbox[3]) / 2 };
  const utm = makeUtm(window.proj4, c.lat, c.lon);
  const plan = planSheets(utm, req.bbox, f.fw, f.fh);
  $('pageRule').textContent = `@page { size: ${f.paperW}mm ${f.paperH}mm; margin: 0; }`;
  $('info').innerHTML = `<b>${plan.sheets.length} ${plan.sheets.length === 1 ? 'sheet' : 'sheets'}</b>, each ${(plan.Wm / 1000).toFixed(1)} by ${(plan.Hm / 1000).toFixed(1)} km. Neighbouring sheets overlap by 1 km.`;
  $('printBtn').disabled = false;
  const gamma = convergence(utm, c.lat, c.lon);
  const token = ++renderToken;
  const wantData = opts.contour !== 'none' || opts.trails;
  if (wantData) $('info').innerHTML += '<br>Loading elevation and trails…';
  const data = await loadData(plan, utm, opts);
  if (token !== renderToken) return;
  if (data.errs?.length) $('info').innerHTML += `<br><b>Could not load ${esc(data.errs.join(', '))}. Printing without it.</b>`;
  else if (wantData) $('info').innerHTML = $('info').innerHTML.replace('<br>Loading elevation and trails…', `<br>${data.lines.length} contour lines and ${data.trails.length} trails and roads.${data.extraNote ? ` Extra sources: ${esc(data.extraNote)}.` : ''}`);
  root.innerHTML = plan.sheets.map((s, i) => sheetHtml(s, i, plan.sheets.length, f, utm, opts, gamma, data)).join('');
  startCleaning();
}

// Tiles marked data-clean are loaded cross-origin, cleaned of the red military hatch on a canvas,
// and swapped for the cleaned copy. Printing waits until they are done.
let pending = 0;
function setPending(n) {
  pending = n;
  $('printBtn').disabled = n > 0 || !req;
  $('printBtn').textContent = n > 0 ? `Cleaning map tiles, ${n} left…` : 'Print';
}
function startCleaning() { setPending(document.querySelectorAll('#sheets img[data-clean]').length); }
$('sheets').addEventListener('load', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.clean || img.dataset.done) return;
  img.dataset.done = '1';
  try {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    removeHatch(d);
    ctx.putImageData(d, 0, 0);
    img.src = c.toDataURL('image/png');
  } catch { /* leave the tile as loaded */ }
  setPending(pending - 1);
}, true);
$('sheets').addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.clean || img.dataset.done) return;
  // the tile server did not allow cross-origin use: load it plainly, uncleaned
  img.dataset.done = '1';
  img.removeAttribute('crossorigin');
  img.src = img.src;
  setPending(pending - 1);
}, true);

// Project lat/lon polylines onto a sheet (mm) and return path data, dropping points < 0.15 mm apart.
function toPath(pts, s, utm, W, H) {
  let d = '', lx = null, ly = null, any = false;
  for (const p of pts) {
    const [E, N] = utm.fwd(p[0] ?? p.lat, p[1] ?? p.lon);
    const [x, y] = enToMm(s, E, N);
    if (lx !== null && Math.abs(x - lx) < 0.15 && Math.abs(y - ly) < 0.15) continue;
    d += `${d ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
    if (x > -5 && x < W + 5 && y > -5 && y < H + 5) any = true;
    lx = x; ly = y;
  }
  return any ? d : '';
}

/** Index contour labels: one about every 90 mm along the line, upright, away from the frame edge. */
function contourLabels(line, s, utm, W, H, unit) {
  const mm = line.pts.map((p) => { const [E, N] = utm.fwd(p[0], p[1]); return enToMm(s, E, N); });
  const out = [];
  let acc = 60;
  for (let i = 1; i < mm.length; i++) {
    const [x0, y0] = mm[i - 1], [x1, y1] = mm[i];
    acc += Math.hypot(x1 - x0, y1 - y0);
    if (acc < 90) continue;
    const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    if (x < 8 || x > W - 8 || y < 8 || y > H - 8) continue;
    acc = 0;
    let a = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
    if (a > 90) a -= 180;
    if (a < -90) a += 180;
    out.push(`<text transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${a.toFixed(1)})" text-anchor="middle" font-size="2.3" font-weight="700" fill="#6b3f12" stroke="#fff" stroke-width="0.7" paint-order="stroke">${levelLabel(line.level, unit)}</text>`);
  }
  return out.join('');
}

function sheetHtml(s, idx, total, f, utm, opts, gamma, data) {
  const left = f.margin + f.gutter;
  const top = f.margin + f.header + f.gutter;
  const ZOOM = Math.min(16, NATIVE_ZOOM[opts.base]);
  const L = tileLayer(utm, s, ZOOM);
  const t = L.tiles;
  const url = BASES[opts.base];
  let imgs = '';
  if (url) for (let ty = t.ty0; ty <= t.ty1; ty++) {
    for (let tx = t.tx0; tx <= t.tx1; tx++) {
      imgs += `<img alt="" loading="eager" ${opts.hide && opts.base === 'otm' ? 'crossorigin="anonymous" data-clean="1"' : ''} src="${url(ZOOM, tx, ty)}" style="left:${tx * 256 - t.X0}px;top:${ty * 256 - t.Y0}px">`;
    }
  }
  const W = f.fw, H = f.fh;
  const es = gridLines(s, 'E'), ns = gridLines(s, 'N');
  const km2 = (v) => String(Math.floor(v / 1000) % 100).padStart(2, '0');
  const gl = [];
  for (const e of es) {
    gl.push(`<line x1="${e.mm}" y1="0" x2="${e.mm}" y2="${H}" class="g"/>`);
    gl.push(`<text x="${e.mm}" y="-1.6" text-anchor="middle" font-size="3.2" font-weight="700">${km2(e.value)}</text>`);
    gl.push(`<text x="${e.mm}" y="${H + 4.2}" text-anchor="middle" font-size="3.2" font-weight="700">${km2(e.value)}</text>`);
  }
  for (const n of ns) {
    gl.push(`<line x1="0" y1="${n.mm}" x2="${W}" y2="${n.mm}" class="g"/>`);
    gl.push(`<text x="-1.6" y="${n.mm + 1.1}" text-anchor="end" font-size="3.2" font-weight="700">${km2(n.value)}</text>`);
    gl.push(`<text x="${W + 1.6}" y="${n.mm + 1.1}" text-anchor="start" font-size="3.2" font-weight="700">${km2(n.value)}</text>`);
  }
  // 100 m ticks along all four frame edges
  const tick = [];
  for (let m = 0; m <= W; m += 4) {
    const long = Math.abs((m % 40) ) < 1e-9;
    if (!long) tick.push(`<line x1="${m}" y1="0" x2="${m}" y2="2" class="t"/><line x1="${m}" y1="${H}" x2="${m}" y2="${H - 2}" class="t"/>`);
  }
  for (let m = 0; m <= H; m += 4) {
    if (m % 40) tick.push(`<line x1="0" y1="${m}" x2="2" y2="${m}" class="t"/><line x1="${W}" y1="${m}" x2="${W - 2}" y2="${m}" class="t"/>`);
  }
  // 100 km square letters for the four corners
  const corner = (E, N) => { const p = utm.inv(E, N); return toMGRS(p.lat, p.lon, 0); };
  const squares = [...new Set([corner(s.e0 + 1, s.n0 + 1), corner(s.e0 + s.Wm - 1, s.n0 + 1), corner(s.e0 + 1, s.n0 + s.Hm - 1), corner(s.e0 + s.Wm - 1, s.n0 + s.Hm - 1)])];
  let outline = '';
  if (opts.outline && req.rings) {
    outline = req.rings.map((ring) => {
      const d = ring.map((p, i) => { const [E, N] = utm.fwd(p.lat, p.lon); const [x, y] = enToMm(s, E, N); return `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`; }).join(' ') + 'Z';
      return `<path d="${d}" fill="none" stroke="#1f6b2e" stroke-width="0.5" stroke-dasharray="2 1.2"/>`;
    }).join('');
  }
  // contours and trails as vector lines
  let topo = '';
  if (data.lines.length) {
    const thin = [], thick = [], lbl = [];
    for (const l of data.lines) {
      const d = toPath(l.pts, s, utm, W, H);
      if (!d) continue;
      (l.index ? thick : thin).push(d);
      if (l.index) lbl.push(contourLabels(l, s, utm, W, H, data.unit));
    }
    topo += `<path d="${thin.join('')}" fill="none" stroke="#a0622d" stroke-width="0.14" stroke-linejoin="round"/>
      <path d="${thick.join('')}" fill="none" stroke="#8b5a2b" stroke-width="0.32" stroke-linejoin="round"/>${lbl.join('')}`;
  }
  if (data.trails.length) {
    const by = { road: [], track: [], path: [] };
    for (const t of data.trails) { const d = toPath(t.pts, s, utm, W, H); if (d) by[t.kind].push(d); }
    topo += `<path d="${by.road.join('')}" fill="none" stroke="#444" stroke-width="0.5"/>
      <path d="${by.track.join('')}" fill="none" stroke="#8a4b08" stroke-width="0.4"/>
      <path d="${by.path.join('')}" fill="none" stroke="#3b1d06" stroke-width="0.35" stroke-dasharray="1.3 0.9"/>`;
  }
  const key = [data.lines.length ? `Contours ${INTERVALS[opts.contour].label}` : '', data.trails.length ? 'Dashed brown trails, solid brown tracks, grey roads' : ''].filter(Boolean).join('. ');
  // footer: scale bar (1 km = 40 mm, 100 m steps), 100 mm calibration line, declination diagram
  const fy = H + 16; // footer baseline relative to frame top
  let bar = `<text x="0" y="${fy - 1.5}" font-size="2.6">Scale 1:25 000. Grid squares are 1 km. 1 km = 40 mm.</text>`;
  for (let i = 0; i < 10; i++) bar += `<rect x="${i * 4}" y="${fy}" width="4" height="1.6" fill="${i % 2 ? '#fff' : '#000'}" stroke="#000" stroke-width="0.2"/>`;
  bar += `<text x="0" y="${fy + 5}" font-size="2.4" text-anchor="middle">0</text><text x="40" y="${fy + 5}" font-size="2.4" text-anchor="middle">1 km</text>`;
  const cal = `<line x1="50" y1="${fy + 0.8}" x2="150" y2="${fy + 0.8}" stroke="#000" stroke-width="0.35"/><line x1="50" y1="${fy - 1}" x2="50" y2="${fy + 2.6}" stroke="#000" stroke-width="0.35"/><line x1="150" y1="${fy - 1}" x2="150" y2="${fy + 2.6}" stroke="#000" stroke-width="0.35"/>
    <text x="100" y="${fy + 5}" font-size="2.4" text-anchor="middle">Calibration. This line must measure 100 mm.</text>`;
  const gm = opts.decl - gamma; // magnetic north relative to grid north, degrees east
  const dx = W - 24;
  const ar = (len, angle, label, dash) => {
    const a = (angle * Math.PI) / 180;
    return `<line x1="${dx}" y1="${fy + 12}" x2="${dx + Math.sin(a) * len}" y2="${fy + 12 - Math.cos(a) * len}" stroke="#000" stroke-width="0.35" ${dash ? 'stroke-dasharray="1 0.8"' : ''}/>
      <text x="${dx + Math.sin(a) * len + (label === 'GN' ? -1 : 1)}" y="${fy + 12 - Math.cos(a) * len - 0.6}" font-size="2.2" text-anchor="${label === 'GN' ? 'end' : 'start'}">${label}</text>`;
  };
  const decl = ar(10, 0, 'GN', false) + ar(10, gm, 'MN', true) +
    `<text x="${dx - 3}" y="${fy + 8}" font-size="2.4" text-anchor="end">G-M angle ${gm.toFixed(1)}° east</text>`;
  const title = `<text x="0" y="-9" font-size="4.2" font-weight="700">${esc(req.name || 'Course area')}</text>
    <text x="${W}" y="-9" font-size="3" text-anchor="end">Sheet ${idx + 1} of ${total}</text>
    <text x="0" y="${H + 10}" font-size="2.4">MGRS grid ${esc(squares.join(' / '))}. WGS84. Declination ${opts.decl}° east.${key ? ' ' + esc(key) + '.' : ''}</text>`;
  return `<section class="sheet" style="width:${f.paperW}mm;height:${f.paperH - 1}mm">
    <div class="frame" style="left:${left}mm;top:${top}mm;width:${W}mm;height:${H}mm">
      <div class="tiles" style="transform:matrix(${L.matrix.map((v) => v.toFixed(8)).join(',')})">${imgs}</div>
    </div>
    <svg class="overlay" style="left:${left}mm;top:${top}mm" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}" overflow="visible">
      <style>.g{stroke:#8b1a1a;stroke-width:0.25}.t{stroke:#8b1a1a;stroke-width:0.25}</style>
      <clipPath id="c${idx}"><rect x="0" y="0" width="${W}" height="${H}"/></clipPath>
      <g clip-path="url(#c${idx})">${topo}${gl.filter((x) => x.startsWith('<line')).join('')}${tick.join('')}${outline}</g>
      ${gl.filter((x) => x.startsWith('<text')).join('')}
      <rect x="0" y="0" width="${W}" height="${H}" fill="none" stroke="#000" stroke-width="0.4"/>
      ${title}${bar}${cal}${decl}
    </svg>
  </section>`;
}

for (const id of ['paper', 'orient', 'base', 'decl', 'outline', 'contour', 'trails', 'more', 'hide']) $(id).addEventListener('change', render);
$('printBtn').onclick = () => window.print();
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
