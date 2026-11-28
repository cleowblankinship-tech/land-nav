// Removes the red diagonal hatch that OpenTopoMap draws over military land (it hides terrain).
// Works on ImageData-like {data: RGBA bytes, width, height}. Pixels that look like the pink-red
// hatch are replaced with the average of the nearby pixels that are not.

/** Pink-red: red clearly above green and blue, which are close to each other (so orange roads and brown contours do not match). */
export function isHatch(r, g, b) {
  return r >= 150 && r - Math.max(g, b) >= 32 && Math.abs(g - b) <= 30;
}

export function removeHatch(img) {
  const { data, width: w, height: h } = img;
  const mask = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (data[o + 3] > 0 && isHatch(data[o], data[o + 1], data[o + 2])) { mask[i] = 1; count++; }
  }
  if (!count) return 0;
  // grow the mask by one pixel to catch the anti-aliased edges of each stripe
  const grown = new Uint8Array(mask);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const o = (ny * w + nx) * 4;
        // only neighbours that are at least a little pink (stripe edges), so roads and lines next to a stripe stay crisp
        if (data[o] - Math.max(data[o + 1], data[o + 2]) >= 12 && Math.abs(data[o + 1] - data[o + 2]) <= 35) grown[ny * w + nx] = 1;
      }
    }
  }
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!grown[y * w + x]) continue;
      for (let R = 3; R <= 7; R += 2) { // widen the search until clean pixels are found
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = -R; dy <= R; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -R; dx <= R; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w || grown[ny * w + nx]) continue;
            const o = (ny * w + nx) * 4;
            r += data[o]; g += data[o + 1]; b += data[o + 2]; n++;
          }
        }
        if (n >= 4) {
          const o = (y * w + x) * 4;
          out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
          break;
        }
      }
    }
  }
  data.set(out);
  return count;
}
