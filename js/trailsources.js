// Extra trail data beyond OpenStreetMap: USGS National Map and US Forest Service
// ArcGIS REST services, queried straight from the browser. Layer ids are looked
// up at run time (by name) so a renumbered service does not break us. Every
// source is best effort: one failing never blocks the others.

export const SOURCES = {
  usgs: {
    label: 'USGS',
    service: 'https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer',
    layerName: /trail/i,
  },
  usfs: {
    label: 'Forest Service',
    service: 'https://apps.fs.usda.gov/arcgis/rest/services/EDW/EDW_TrailNFSPublish_01/MapServer',
    layerName: /trail/i,
  },
};

/** How each extra source is drawn on the setup map. */
export const SOURCE_STYLE = {
  usgs: { color: '#6a1b9a', weight: 2, dashArray: '2 4' },
  usfs: { color: '#1b6a3a', weight: 2, dashArray: '6 3' },
};

const timeoutFetch = async (fetchFn, url, ms = 25000) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetchFn(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
};

/** Ids of layers in the service whose name matches. */
export async function discoverLayers(source, fetchFn = fetch) {
  const info = await timeoutFetch(fetchFn, `${source.service}?f=json`);
  const found = (info.layers ?? []).filter((l) => source.layerName.test(l.name) && !(l.subLayerIds?.length));
  if (!found.length) throw new Error('no trail layer found');
  return found.map((l) => l.id);
}

/** GeoJSON lines -> [{pts:[{lat,lon}], name}]. Handles LineString and MultiLineString. */
export function linesFromGeoJson(gj) {
  const out = [];
  for (const f of gj.features ?? []) {
    const g = f.geometry;
    if (!g) continue;
    const props = f.properties ?? {};
    const name = props.NAME || props.TRAIL_NAME || props.name || props.Name || '';
    const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const part of parts) {
      if (part.length < 2) continue;
      out.push({ name: String(name), pts: part.map(([lon, lat]) => ({ lat, lon })) });
    }
  }
  return out;
}

/** Query one layer for everything intersecting bbox [s,w,n,e], following paging. */
export async function queryLayer(source, layerId, bbox, fetchFn = fetch) {
  const [s, w, n, e] = bbox;
  const all = [];
  for (let page = 0; page < 6; page++) {
    const p = new URLSearchParams({
      where: '1=1', geometry: `${w},${s},${e},${n}`, geometryType: 'esriGeometryEnvelope', inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'true', outSR: '4326', f: 'geojson',
      resultOffset: String(page * 1000), resultRecordCount: '1000',
    });
    const gj = await timeoutFetch(fetchFn, `${source.service}/${layerId}/query?${p}`);
    if (gj.error) throw new Error(gj.error.message || 'service error');
    all.push(...linesFromGeoJson(gj));
    const more = gj.exceededTransferLimit || gj.properties?.exceededTransferLimit;
    if (!more) break;
  }
  return all;
}

/**
 * All extra sources in parallel.
 * -> { lines: {usgs:[...], usfs:[...]}, errors: {usgs:'message'} }
 */
export async function fetchExtraTrails(bbox, { sources = Object.keys(SOURCES), fetchFn = fetch } = {}) {
  const lines = {}, errors = {};
  for (const key of sources) lines[key] = []; // keep a stable order for display
  await Promise.all(sources.map(async (key) => {
    const src = SOURCES[key];
    try {
      const ids = await discoverLayers(src, fetchFn);
      const parts = await Promise.all(ids.map((id) => queryLayer(src, id, bbox, fetchFn)));
      lines[key] = parts.flat().map((l) => ({ ...l, source: key, kind: 'path' }));
    } catch (e) {
      lines[key] = [];
      errors[key] = e.name === 'AbortError' ? 'timed out' : e.message;
    }
  }));
  return { lines, errors };
}

/** One line for the status text: "USGS 120, Forest Service 0 (could not load)". */
export function summarize({ lines, errors }) {
  return Object.keys(lines).map((k) => `${SOURCES[k].label} ${errors[k] ? `failed, ${errors[k]}` : lines[k].length}`).join(', ');
}
