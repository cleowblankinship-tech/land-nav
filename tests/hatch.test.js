import test from 'node:test';
import assert from 'node:assert/strict';
import { isHatch, removeHatch } from '../js/hatch.js';

const make = (w, h, fill) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...fill, 255], i * 4);
  return { data, width: w, height: h };
};
const put = (img, x, y, c) => img.data.set([...c, 255], (y * img.width + x) * 4);
const get = (img, x, y) => [...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];

test('hatch colours match, roads, contours, water and forest do not', () => {
  assert.ok(isHatch(255, 170, 170)); // hatch over white
  assert.ok(isHatch(227, 142, 142)); // hatch over grey
  assert.ok(isHatch(240, 120, 125));
  assert.ok(!isHatch(241, 154, 44)); // orange road
  assert.ok(!isHatch(190, 120, 60)); // brown contour
  assert.ok(!isHatch(170, 210, 255)); // water
  assert.ok(!isHatch(200, 220, 160)); // light green
  assert.ok(!isHatch(238, 207, 164)); // tan terrain, or road mixed with background
  assert.ok(!isHatch(255, 255, 255)); // white
  assert.ok(!isHatch(60, 60, 60)); // black road
});

test('diagonal hatch over a light background is filled back in, other features survive', () => {
  const bg = [236, 238, 232];
  const img = make(64, 64, bg);
  // 3 px wide diagonal stripes every 14 px
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (((x + y) % 14) < 3) put(img, x, y, [250, 150, 150]);
  // a horizontal orange road and a brown contour dot, drawn on top of where stripes were not
  for (let x = 0; x < 64; x++) put(img, x, 20, [241, 154, 44]);
  put(img, 30, 40, [190, 120, 60]);
  const before = removeHatch.length; // keep linter quiet about unused
  const n = removeHatch(img);
  assert.ok(n > 500, `hatch pixels ${n}`);
  // no pinkish pixels remain
  let left = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const [r, g, b] = get(img, x, y); if (isHatch(r, g, b)) left++; }
  assert.equal(left, 0);
  // background restored closely where a stripe used to be (pixel 0,0 is on a stripe)
  const [r, g, b] = get(img, 3, 11);
  assert.ok(Math.abs(r - bg[0]) < 25 && Math.abs(g - bg[1]) < 25 && Math.abs(b - bg[2]) < 25, `${r},${g},${b}`);
  // the road row is untouched except where it crossed stripes and got orange-tinted neighbours
  assert.deepEqual(get(img, 40, 20).map((v) => Math.round(v / 20)), [241, 154, 44].map((v) => Math.round(v / 20)));
  assert.deepEqual(get(img, 30, 40), [190, 120, 60]);
});

test('an image with no hatch is left exactly as is', () => {
  const img = make(16, 16, [200, 220, 200]);
  const copy = new Uint8ClampedArray(img.data);
  assert.equal(removeHatch(img), 0);
  assert.deepEqual([...img.data], [...copy]);
});

test('transparent pixels are ignored', () => {
  const img = make(8, 8, [255, 150, 150]);
  for (let i = 0; i < 64; i++) img.data[i * 4 + 3] = 0;
  assert.equal(removeHatch(img), 0);
});
