// Private map: import a georeferenced PDF (for example a government installation map)
// into THIS browser only. The file is read locally, cut into image chunks and kept in
// IndexedDB on this device. Nothing is uploaded and nothing goes into the repository.
import { findGeoreference, makeGeoref } from './geopdf.js';
import { pxToLl } from './print.js';

const DB = 'landnav-private';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('maps', { keyPath: 'id' });
      req.result.createObjectStore('chunks');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const done = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
const result = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

export async function listMaps() {
  const db = await openDb();
  return result(db.transaction('maps').objectStore('maps').getAll());
}
export async function getMap(id) {
  const db = await openDb();
  return result(db.transaction('maps').objectStore('maps').get(id));
}
async function putChunk(id, key, blob) {
  const db = await openDb();
  const tx = db.transaction('chunks', 'readwrite');
  tx.objectStore('chunks').put(blob, `${id}:${key}`);
  await done(tx);
}
export async function getChunk(id, key) {
  const db = await openDb();
  return result(db.transaction('chunks').objectStore('chunks').get(`${id}:${key}`));
}
export async function deleteMap(id) {
  const db = await openDb();
  const tx = db.transaction(['maps', 'chunks'], 'readwrite');
  tx.objectStore('maps').delete(id);
  tx.objectStore('chunks').delete(IDBKeyRange.bound(`${id}:`, `${id}:￿`));
  await done(tx);
}

const toBlob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));

/**
 * Read the PDF, find its map coordinates, render the map area into chunks, store them.
 * -> the saved map record. onProgress(done, total, message).
 */
export async function importPdf(file, proj4, { onProgress = () => {}, scale = 3, chunk = 1024 } = {}) {
  onProgress(0, 1, 'Reading the file…');
  const buf = await file.arrayBuffer();
  const text = new TextDecoder('latin1').decode(buf);
  const geo = findGeoreference(text);
  if (!geo) throw new Error('This PDF has no map coordinates in it. It needs to be a GeoPDF.');
  const georef = makeGeoref(proj4, geo);
  if (georef.residual > 25) throw new Error('The map coordinates in this PDF do not line up, so it cannot be placed.');

  onProgress(0, 1, 'Loading the PDF reader…');
  const pdfjs = await import('../vendor/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buf) });
  const doc = await loadingTask.promise;
  try {
    const page = await doc.getPage(1);
    if (page.rotate) throw new Error('Rotated PDF pages are not supported yet.');
    const view = page.view; // [x0, y0, x1, y1]
    const { xmin, xmax, ymin, ymax } = georef.bounds;
    const wPx = Math.ceil((xmax - xmin) * scale), hPx = Math.ceil((ymax - ymin) * scale);
    const cols = Math.ceil(wPx / chunk), rows = Math.ceil(hPx / chunk);
    const id = Date.now().toString(36);
    const total = cols * rows;
    let n = 0;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = chunk;
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        onProgress(n, total, `Preparing the map, piece ${n + 1} of ${total}…`);
        const viewport = page.getViewport({
          scale,
          offsetX: -(xmin - view[0]) * scale - cx * chunk,
          offsetY: (ymax - view[3]) * scale - cy * chunk,
        });
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, chunk, chunk);
        await page.render({ canvasContext: ctx, canvas, viewport }).promise;
        await putChunk(id, `${cx},${cy}`, await toBlob(canvas));
        n++;
      }
    }
    // a small overview of the whole map, used when zoomed far out so a tile does not need every piece
    onProgress(total, total, 'Making the overview…');
    const ovScale = 0.75;
    const wOv = Math.ceil((xmax - xmin) * ovScale), hOv = Math.ceil((ymax - ymin) * ovScale);
    const ovCanvas = document.createElement('canvas');
    ovCanvas.width = wOv;
    ovCanvas.height = hOv;
    const octx = ovCanvas.getContext('2d');
    octx.fillStyle = '#fff';
    octx.fillRect(0, 0, wOv, hOv);
    await page.render({
      canvasContext: octx, canvas: ovCanvas,
      viewport: page.getViewport({ scale: ovScale, offsetX: -(xmin - view[0]) * ovScale, offsetY: (ymax - view[3]) * ovScale }),
    }).promise;
    await putChunk(id, 'ov', await toBlob(ovCanvas));
    const corners = [[xmin, ymin], [xmax, ymin], [xmax, ymax], [xmin, ymax]].map(([x, y]) => georef.ptToLatLon(x, y));
    const rec = {
      id, name: file.name.replace(/\.pdf$/i, ''), size: file.size, importedAt: Date.now(),
      scale, chunk, wPx, hPx, cols, rows, geo, ovScale, wOv, hOv,
      bounds: [Math.min(...corners.map((c) => c.lat)), Math.min(...corners.map((c) => c.lon)), Math.max(...corners.map((c) => c.lat)), Math.max(...corners.map((c) => c.lon))],
    };
    const db = await openDb();
    const tx = db.transaction('maps', 'readwrite');
    tx.objectStore('maps').put(rec);
    await done(tx);
    onProgress(total, total, 'Done.');
    return rec;
  } finally {
    await loadingTask.destroy();
  }
}

/** A Leaflet tile layer that draws the stored map, placed by its coordinates. `L` and proj4 are passed in. */
export function createPrivateLayer(L, proj4, rec, { opacity = 1 } = {}) {
  const georef = makeGeoref(proj4, rec.geo);
  const { xmin, ymax } = georef.bounds;
  const S = rec.scale, C = rec.chunk;
  const cache = new Map(); // "cx,cy" -> Promise<ImageBitmap | null>, least recently used first
  const chunkBitmap = (cx, cy) => {
    const key = cx === 'ov' ? 'ov' : `${cx},${cy}`;
    if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
    const p = getChunk(rec.id, key).then((blob) => (blob ? createImageBitmap(blob) : null)).catch(() => null);
    cache.set(key, p);
    if (cache.size > 24) cache.delete(cache.keys().next().value); // let the garbage collector free it; it may still be drawing
    return p;
  };
  const rasterOf = (z, gx, gy) => { // global mercator pixel -> raster pixel of the stored map
    const ll = pxToLl(gx, gy, z);
    const [E, N] = proj4('EPSG:4326', georef.def, [ll.lon, ll.lat]);
    const [X, Y] = georef.enToPt(E, N);
    return [(X - xmin) * S, (ymax - Y) * S];
  };
  const Layer = L.GridLayer.extend({
    createTile(coords, cb) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 256;
      const gx = coords.x * 256, gy = coords.y * 256;
      const r0 = rasterOf(coords.z, gx, gy), r1 = rasterOf(coords.z, gx + 256, gy), r2 = rasterOf(coords.z, gx, gy + 256), r3 = rasterOf(coords.z, gx + 256, gy + 256);
      const xs = [r0[0], r1[0], r2[0], r3[0]], ys = [r0[1], r1[1], r2[1], r3[1]];
      const ratio = Math.hypot(r1[0] - r0[0], r1[1] - r0[1]) / 256; // raster pixels per tile pixel
      if (rec.ovScale && ratio >= 3) { // zoomed far out: draw from the overview instead
        const k = rec.ovScale / S;
        const o0 = [r0[0] * k, r0[1] * k], o1 = [r1[0] * k, r1[1] * k], o2 = [r2[0] * k, r2[1] * k];
        const a2 = (o1[0] - o0[0]) / 256, d2 = (o1[1] - o0[1]) / 256, b2 = (o2[0] - o0[0]) / 256, e2 = (o2[1] - o0[1]) / 256;
        const det2 = a2 * e2 - b2 * d2;
        const ia2 = e2 / det2, ib2 = -b2 / det2, id2 = -d2 / det2, ie2 = a2 / det2;
        chunkBitmap('ov', 0).then((bm) => {
          if (bm) {
            const ctx = tile.getContext('2d');
            ctx.imageSmoothingQuality = 'high';
            ctx.setTransform(ia2, id2, ib2, ie2, -(ia2 * o0[0] + ib2 * o0[1]), -(id2 * o0[0] + ie2 * o0[1]));
            ctx.beginPath();
            ctx.rect(0, 0, rec.wOv, rec.hOv);
            ctx.clip();
            ctx.drawImage(bm, 0, 0);
          }
          cb(null, tile);
        }).catch((err) => cb(err, tile));
        return tile;
      }
      const c0 = Math.max(0, Math.floor(Math.min(...xs) / C)), c1 = Math.min(rec.cols - 1, Math.floor(Math.max(...xs) / C));
      const k0 = Math.max(0, Math.floor(Math.min(...ys) / C)), k1 = Math.min(rec.rows - 1, Math.floor(Math.max(...ys) / C));
      if (c1 < c0 || k1 < k0) { setTimeout(() => cb(null, tile)); return tile; }
      // tile px -> raster px, then invert to draw raster content into the tile
      const a = (r1[0] - r0[0]) / 256, d = (r1[1] - r0[1]) / 256, b = (r2[0] - r0[0]) / 256, e = (r2[1] - r0[1]) / 256;
      const det = a * e - b * d;
      const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
      const iE = -(ia * r0[0] + ib * r0[1]), iF = -(id * r0[0] + ie * r0[1]);
      const jobs = [];
      for (let ky = k0; ky <= k1; ky++) for (let kx = c0; kx <= c1; kx++) jobs.push(chunkBitmap(kx, ky).then((bm) => [kx, ky, bm]));
      Promise.all(jobs).then((list) => {
        const ctx = tile.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.setTransform(ia, id, ib, ie, iE, iF);
        ctx.beginPath();
        ctx.rect(0, 0, rec.wPx, rec.hPx);
        ctx.clip();
        for (const [kx, ky, bm] of list) if (bm) ctx.drawImage(bm, kx * C - 0.5, ky * C - 0.5, C + 1, C + 1); // +1 hides seams
        cb(null, tile);
      }).catch((err) => cb(err, tile));
      return tile;
    },
  });
  const [s, w, n, e] = rec.bounds;
  return new Layer({ tileSize: 256, opacity, maxNativeZoom: 16, maxZoom: 19, bounds: L.latLngBounds([s, w], [n, e]), attribution: '' });
}
