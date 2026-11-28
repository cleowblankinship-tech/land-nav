import test from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import { parseSquare, squareOrigin, boxFromSquares } from '../js/mgrsbox.js';
import { toMGRS, haversine } from '../js/geo.js';

const D = { zone: 13, band: 'S' };

test('parseSquare accepts the usual spellings and resolutions', () => {
  assert.deepEqual([parseSquare('EC1683', D).res, parseSquare('ec 16 83', D).letters], [1000, 'EC']);
  assert.equal(parseSquare('13S EC 1683').zone, 13);
  assert.equal(parseSquare('13SEC168830').res, 100);
  assert.equal(parseSquare('EC16288304', D).res, 10);
  assert.throws(() => parseSquare('EC168', D)); // odd digits
  assert.throws(() => parseSquare('hello', D));
  assert.throws(() => parseSquare('EC1683')); // no zone known
});

test('square origin is the lower left corner: EC1683 is easting 516 km, northing 4 283 km', () => {
  const o = squareOrigin(proj4, parseSquare('EC1683', D));
  assert.equal(o.e, 516000);
  assert.equal(o.n, 4283000);
});

test('EC1683 to EC1979 covers both squares: 4 km wide by 5 km tall', () => {
  const box = boxFromSquares(proj4, 'EC1683', 'EC1979', D);
  assert.equal(box.widthM, 4000); // eastings 16, 17, 18, 19
  assert.equal(box.heightM, 5000); // northings 79, 80, 81, 82, 83
  assert.equal(box.label, 'EC1683 to EC1979');
  // order does not matter
  const flipped = boxFromSquares(proj4, 'EC1979', 'EC1683', D);
  assert.equal(flipped.widthM, 4000);
});

test('ring corners land on the right grid squares', () => {
  const { ring } = boxFromSquares(proj4, 'EC1683', 'EC1979', D);
  const lats = ring.map((p) => p.lat), lons = ring.map((p) => p.lon);
  // corners are well inside their squares when nudged 100 m inward; check by MGRS of the centre of the box
  const centre = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2 };
  assert.equal(toMGRS(centre.lat, centre.lon, 2), '13S EC 18 81');
  // box is about 4 km by 5 km on the ground
  const w = haversine({ lat: centre.lat, lon: Math.min(...lons) }, { lat: centre.lat, lon: Math.max(...lons) });
  const h = haversine({ lat: Math.min(...lats), lon: centre.lon }, { lat: Math.max(...lats), lon: centre.lon });
  assert.ok(Math.abs(w - 4000) < 25, `w ${w}`);
  assert.ok(Math.abs(h - 5000) < 25, `h ${h}`);
  assert.ok(ring.length > 20);
});

test('squares in different zones are refused', () => {
  assert.throws(() => boxFromSquares(proj4, '13S EC1683', '12S VC1979'), /same grid zone/);
});

test('a single square gives a 1 km box', () => {
  const b = boxFromSquares(proj4, 'EC1683', 'EC1683', D);
  assert.deepEqual([b.widthM, b.heightM], [1000, 1000]);
});
