import test from 'node:test';
import assert from 'node:assert/strict';
import { contoursFromElevation, INTERVALS, levelLabel, FT } from '../js/contours.js';
import { haversine } from '../js/geo.js';

const bbox = [38.86, -104.77, 38.88, -104.74];
const centre = { lat: 38.87, lon: -104.755 };

test('a tilted plane gives straight contours at the right elevations', () => {
  // rises 0.1 m per metre going north, base 1900 m at the south edge
  const elev = (lat) => 1900 + (lat - 38.86) * 111195 * 0.1;
  const lines = contoursFromElevation(elev, bbox, { intervalM: 20, smooth: 0 });
  assert.ok(lines.length >= 10, `${lines.length} lines`);
  for (const l of lines) {
    assert.equal(l.level % 20, 0);
    for (const [lat] of l.pts) assert.ok(Math.abs(elev(lat) - l.level) < 0.5, `${elev(lat)} vs ${l.level}`);
    assert.equal(l.closed, false);
  }
  // 5th line is the index contour
  assert.deepEqual([...new Set(lines.filter((l) => l.index).map((l) => l.level % 100))], [0]);
});

test('a cone hill gives closed rings that tighten toward the summit', () => {
  const elev = (lat, lon) => 2000 - 0.2 * haversine({ lat, lon }, centre); // 2000 m summit, 20% slope
  const lines = contoursFromElevation(elev, bbox, { intervalM: 40, smooth: 0 });
  const rings = lines.filter((l) => l.closed);
  assert.ok(rings.length >= 4, `${rings.length} rings`);
  // every point on a ring is at the contour's distance from the summit (level 1960 => 200 m)
  for (const r of rings) {
    const want = (2000 - r.level) / 0.2;
    for (const [lat, lon] of r.pts) assert.ok(Math.abs(haversine({ lat, lon }, centre) - want) < 12, `${r.level}: ${haversine({ lat, lon }, centre)} vs ${want}`);
  }
  const sorted = [...rings].sort((a, b) => a.level - b.level);
  assert.ok(sorted.at(-1).pts.length < sorted[0].pts.length + 5);
});

test('NaN holes (no data) are skipped instead of breaking lines', () => {
  const elev = (lat, lon) => (lon > -104.755 ? NaN : 1900 + (lat - 38.86) * 8000);
  const lines = contoursFromElevation(elev, bbox, { intervalM: 20, smooth: 0 });
  assert.ok(lines.length > 0);
  for (const l of lines) for (const [, lon] of l.pts) assert.ok(lon <= -104.7549);
});

test('intervals and labels: 40 ft contours land on whole multiples of 40 ft', () => {
  const elev = (lat) => 1900 + (lat - 38.86) * 111195 * 0.1;
  const spec = INTERVALS['40ft'];
  const lines = contoursFromElevation(elev, bbox, { intervalM: spec.intervalM, smooth: 0 });
  for (const l of lines) near((l.level / FT) % 40, 0);
  assert.equal(levelLabel(1800, 'm'), '1,800');
  assert.equal(levelLabel(1828.8, 'ft'), '6,000');
});
function near(v) { assert.ok(Math.abs(v) < 1e-6 || Math.abs(v - 40) < 1e-6, `${v}`); }

test('flat ground gives no contours', () => {
  assert.deepEqual(contoursFromElevation(() => 1900.2, bbox, { intervalM: 10 }), []);
});
