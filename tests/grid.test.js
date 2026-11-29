import test from 'node:test';
import assert from 'node:assert/strict';
import { gridLabel, gridSpacing } from '../js/grid.js';

test('100 m lines read as three digits: northing 4 279 000 to 4 279 200 is 790, 791, 792', () => {
  assert.deepEqual([4279000, 4279100, 4279200].map((v) => gridLabel(v, 100)), ['790', '791', '792']);
  assert.equal(gridLabel(4280000, 100), '800');
  assert.equal(gridLabel(517900, 100), '179'); // easting
  assert.equal(gridLabel(500300, 100), '003'); // leading zeros kept
});

test('1 km lines stay two digits', () => {
  assert.equal(gridLabel(4279000, 1000), '79');
  assert.equal(gridLabel(516000, 1000), '16');
  assert.equal(gridLabel(500000, 1000), '00');
});

test('100 m lines from zoom 15', () => {
  assert.equal(gridSpacing(14), 1000);
  assert.equal(gridSpacing(15), 100);
  assert.equal(gridSpacing(18), 100);
});
