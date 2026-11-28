import test from 'node:test';
import assert from 'node:assert/strict';
import { stitchRings, elementRings, parseBoundaries, parseConstraints, areaRule, lineRule, bboxOfLL } from '../js/osm.js';

const g = (...pts) => pts.map(([lat, lon]) => ({ lat, lon }));

test('stitchRings joins segments regardless of direction', () => {
  const rings = stitchRings([
    [[0, 0], [0, 1]],
    [[1, 1], [0, 1]], // reversed
    [[1, 1], [1, 0]],
    [[1, 0], [0, 0]],
  ]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 4);
});

test('multipolygon relation -> outer rings and inner holes', () => {
  const el = {
    type: 'relation', id: 1,
    members: [
      { type: 'way', role: 'outer', geometry: g([0, 0], [0, 10], [10, 10]) },
      { type: 'way', role: 'outer', geometry: g([10, 10], [10, 0], [0, 0]) },
      { type: 'way', role: 'inner', geometry: g([4, 4], [4, 6], [6, 6], [6, 4], [4, 4]) },
    ],
  };
  const r = elementRings(el);
  assert.equal(r.outers.length, 1);
  assert.equal(r.outers[0].length, 4);
  assert.equal(r.inners.length, 1);
});

test('parseBoundaries lists named areas, biggest first', () => {
  const sq = (s) => g([0, 0], [0, s], [s, s], [s, 0], [0, 0]);
  const out = parseBoundaries({
    elements: [
      { type: 'way', id: 1, tags: { name: 'Small', leisure: 'park' }, geometry: sq(1) },
      { type: 'way', id: 2, tags: { name: 'Big', boundary: 'protected_area' }, geometry: sq(5) },
      { type: 'way', id: 3, tags: { leisure: 'park' }, geometry: sq(9) }, // unnamed: dropped
    ],
  });
  assert.deepEqual(out.map((o) => o.name), ['Big', 'Small']);
});

test('tag rules classify water/buildings/trails/roads sensibly', () => {
  assert.equal(areaRule({ natural: 'water' }).kind, 'water');
  assert.equal(areaRule({ building: 'yes' }).kind, 'building');
  assert.equal(areaRule({ landuse: 'residential' }).kind, 'developed');
  assert.equal(areaRule({ access: 'private' }).kind, 'private');
  assert.equal(areaRule({ leisure: 'park' }), null);
  assert.deepEqual(lineRule({ highway: 'path' }), { kind: 'trail', buffer: 0, trail: true });
  assert.equal(lineRule({ highway: 'residential' }).kind, 'road');
  assert.equal(lineRule({ highway: 'track', access: 'private' }).trail, true);
  assert.equal(lineRule({ highway: 'track', access: 'private' }).buffer, 0);
  assert.equal(lineRule({ natural: 'cliff' }).kind, 'cliff');
  assert.equal(lineRule({ highway: 'proposed' }), null);
});

test('parseConstraints splits areas, avoid-lines and trails', () => {
  const sq = g([0, 0], [0, 1], [1, 1], [1, 0], [0, 0]);
  const c = parseConstraints({
    elements: [
      { type: 'way', id: 1, tags: { natural: 'water' }, geometry: sq },
      { type: 'way', id: 2, tags: { building: 'house' }, geometry: sq },
      { type: 'way', id: 3, tags: { highway: 'path' }, geometry: g([0, 0], [1, 1]) },
      { type: 'way', id: 4, tags: { highway: 'residential' }, geometry: g([0, 0], [1, 1]) },
      { type: 'way', id: 5, tags: { natural: 'cliff' }, geometry: g([0, 0], [1, 1]) },
      { type: 'node', id: 6, lat: 0, lon: 0, tags: { natural: 'water' } },
    ],
  });
  assert.equal(c.avoidAreas.length, 2);
  assert.equal(c.trails.length, 2);
  assert.equal(c.avoidLines.length, 2); // road + cliff (paths have no keep-out)
  assert.equal(c.counts.trail, 1);
});

test('bboxOfLL', () => {
  assert.deepEqual(bboxOfLL(g([1, 2], [3, 4]), 1), [0, 1, 4, 5]);
});

import { trailKind, parseTrails } from '../js/osm.js';

test('trailKind separates paths, tracks and roads', () => {
  assert.equal(trailKind({ highway: 'path' }), 'path');
  assert.equal(trailKind({ highway: 'footway' }), 'path');
  assert.equal(trailKind({ highway: 'track' }), 'track');
  assert.equal(trailKind({ highway: 'residential' }), 'road');
  assert.equal(trailKind({ highway: 'proposed' }), null);
  assert.equal(trailKind({ natural: 'water' }), null);
});

test('parseTrails keeps geometry, kind, name and restricted access', () => {
  const t = parseTrails({ elements: [
    { type: 'way', tags: { highway: 'track', name: 'Gate 20 Road', access: 'private' }, geometry: g([0, 0], [1, 1]) },
    { type: 'way', tags: { highway: 'path' }, geometry: g([0, 0], [1, 1]) },
    { type: 'way', tags: { building: 'yes' }, geometry: g([0, 0], [1, 1]) },
  ] });
  assert.equal(t.length, 2);
  assert.deepEqual([t[0].kind, t[0].name, t[0].restricted], ['track', 'Gate 20 Road', true]);
  assert.equal(t[1].restricted, false);
});

test('a military base polygon is not an avoid area, but a range or danger area is', () => {
  assert.equal(areaRule({ landuse: 'military' }), null);
  assert.equal(areaRule({ landuse: 'military', military: 'range' }).kind, 'military site');
  assert.equal(areaRule({ military: 'danger_area' }).kind, 'military site');
});

import { overpass } from '../js/osm.js';

test('overpass gives up on a server that never answers and tries the next one', async () => {
  const tried = [];
  const fetchFn = (url, { signal }) => {
    tried.push(new URL(url).host);
    if (tried.length < 3) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    return Promise.resolve({ ok: true, json: async () => ({ elements: [{ type: 'way', id: 1 }] }) });
  };
  const t0 = Date.now();
  const res = await overpass('q', { timeoutMs: 50, fetchFn });
  assert.equal(res.elements.length, 1);
  assert.equal(tried.length, 3);
  assert.ok(Date.now() - t0 < 2000);
});

test('overpass reports every server when all fail, with the time limit in the message', async () => {
  const fetchFn = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  await assert.rejects(overpass('q', { timeoutMs: 30, fetchFn }), /no answer in 0 s.*no answer/);
});

test('cancelling from outside still stops overpass immediately', async () => {
  const ctl = new AbortController();
  const fetchFn = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const p = overpass('q', { timeoutMs: 10000, fetchFn, signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, /aborted/);
});
