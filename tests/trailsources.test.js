import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, discoverLayers, linesFromGeoJson, queryLayer, fetchExtraTrails, summarize } from '../js/trailsources.js';

const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const line = (name, ...c) => ({ type: 'Feature', properties: { NAME: name }, geometry: { type: 'LineString', coordinates: c } });

test('geojson lines and multilines become point lists, bad geometry is skipped', () => {
  const out = linesFromGeoJson({ features: [
    line('Cheyenne Trail', [-104.8, 38.7], [-104.79, 38.71]),
    { type: 'Feature', properties: { TRAIL_NAME: 'Multi' }, geometry: { type: 'MultiLineString', coordinates: [[[-104.8, 38.7], [-104.7, 38.7]], [[-104.6, 38.6], [-104.5, 38.6]]] } },
    { type: 'Feature', properties: {}, geometry: null },
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-104, 38] } },
    line('one point only', [-104.8, 38.7]),
  ] });
  assert.equal(out.length, 3);
  assert.deepEqual(out[0].pts[0], { lat: 38.7, lon: -104.8 });
  assert.equal(out[0].name, 'Cheyenne Trail');
  assert.equal(out[1].name, 'Multi');
});

test('discoverLayers picks trail layers by name and skips group layers', async () => {
  const fetchFn = async () => json({ layers: [
    { id: 0, name: 'Roads' }, { id: 3, name: 'Trails' }, { id: 5, name: 'Trailheads group', subLayerIds: [6] }, { id: 7, name: 'National Trail Segments' },
  ] });
  assert.deepEqual(await discoverLayers(SOURCES.usgs, fetchFn), [3, 7]);
  await assert.rejects(discoverLayers(SOURCES.usgs, async () => json({ layers: [{ id: 0, name: 'Roads' }] })), /no trail layer/);
});

test('queryLayer sends an envelope query in lon/lat order and follows paging', async () => {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const offset = new URL(url).searchParams.get('resultOffset');
    return json(offset === '0'
      ? { features: [line('a', [-104.8, 38.7], [-104.79, 38.7])], exceededTransferLimit: true }
      : { features: [line('b', [-104.7, 38.6], [-104.69, 38.6])] });
  };
  const out = await queryLayer(SOURCES.usgs, 3, [38.6, -104.9, 38.8, -104.6], fetchFn);
  assert.equal(out.length, 2);
  assert.equal(urls.length, 2);
  const q = new URL(urls[0]).searchParams;
  assert.equal(q.get('geometry'), '-104.9,38.6,-104.6,38.8');
  assert.equal(q.get('inSR'), '4326');
  assert.equal(q.get('f'), 'geojson');
});

test('a service error object is surfaced', async () => {
  await assert.rejects(queryLayer(SOURCES.usfs, 0, [0, 0, 1, 1], async () => json({ error: { message: 'Invalid query' } })), /Invalid query/);
});

test('one failing source does not block the other, and the summary says which', async () => {
  const fetchFn = async (url) => {
    if (url.startsWith(SOURCES.usfs.service)) return json({}, false, 503);
    if (url.includes('?f=json')) return json({ layers: [{ id: 2, name: 'Trails' }] });
    return json({ features: [line('x', [-104.8, 38.7], [-104.79, 38.7]), line('y', [-104.7, 38.6], [-104.69, 38.6])] });
  };
  const r = await fetchExtraTrails([38.6, -104.9, 38.8, -104.6], { fetchFn });
  assert.equal(r.lines.usgs.length, 2);
  assert.equal(r.lines.usgs[0].source, 'usgs');
  assert.equal(r.lines.usfs.length, 0);
  assert.match(r.errors.usfs, /503/);
  assert.equal(summarize(r), 'USGS 2, Forest Service failed, HTTP 503');
});
