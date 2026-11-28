import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const sw = readFileSync('sw.js', 'utf8');
const shell = eval(/const SHELL = (\[[\s\S]*?\]);/.exec(sw)[1]);

test('service worker precache list only names files that exist', () => {
  for (const f of shell) {
    if (f === './') continue;
    assert.ok(existsSync(f), `missing precache file ${f}`);
  }
});

test('every app JS module and page is precached', () => {
  for (const f of readdirSync('js')) assert.ok(shell.includes('js/' + f), `js/${f} not precached`);
  for (const f of readdirSync('.').filter((n) => n.endsWith('.html'))) assert.ok(shell.includes(f), `${f} not precached`);
});

test('manifest icons exist', () => {
  const m = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'));
  for (const i of m.icons) assert.ok(existsSync(i.src), i.src);
});

test('deploy workflow ships every html page and every precached file', () => {
  const wf = readFileSync('.github/workflows/pages.yml', 'utf8');
  assert.match(wf, /cp \*\.html /, 'workflow must copy all html pages, not a hand-kept list');
  for (const dir of ['css', 'js', 'vendor', 'icons']) assert.match(wf, new RegExp(`cp -r [^\\n]*\\b${dir}\\b`), `${dir} not copied`);
});

test('service worker caches map tile hosts only, never the data services', () => {
  const m = /const TILE_HOSTS = (\/.*\/);/.exec(sw);
  const re = eval(m[1]);
  for (const ok of ['a.tile.opentopomap.org', 'tile.openstreetmap.org', 'basemap.nationalmap.gov', 'services.arcgisonline.com', 'server.arcgisonline.com', 'elevation-tiles-prod.s3.amazonaws.com']) assert.ok(re.test(ok), ok);
  for (const no of ['carto.nationalmap.gov', 'apps.fs.usda.gov', 'overpass-api.de', 'nominatim.openstreetmap.org']) assert.ok(!re.test(no), no);
});

import vm from 'node:vm';

test('service worker never hands an old opaque tile to a cors request', async () => {
  // run sw.js with stand-ins for the worker globals and capture its fetch handler
  const handlers = {};
  const store = new Map();
  const cache = {
    match: async (k) => store.get(typeof k === 'string' ? k : k.url) ?? undefined,
    put: async (k, v) => { store.set(typeof k === 'string' ? k : k.url, v); },
    keys: async () => [],
    delete: async () => true,
  };
  const calls = [];
  const sandbox = {
    self: { addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => cache, match: async () => undefined, keys: async () => [], delete: async () => true },
    location: { origin: 'https://site.example' },
    fetch: async (r) => { calls.push(r.url); return { ok: true, type: 'cors', clone() { return this; } }; },
    Request, URL, setTimeout, console,
  };
  vm.runInNewContext(sw, sandbox);
  const url = 'https://a.tile.opentopomap.org/16/1/2.png';
  store.set(url, { type: 'opaque' }); // an old no-cors copy of the same tile
  let answer;
  await handlers.fetch({ request: Object.assign(new Request(url), { }), respondWith: (p) => { answer = p; } });
  const res = await answer;
  // Node's Request defaults to mode "cors", like a crossorigin image
  assert.notEqual(res.type, 'opaque', 'a cors request must not receive the old opaque tile');
  assert.ok(calls.includes(url), 'it went to the network');
  // a plain no-cors request still uses the plain cache entry
  let answer2;
  await handlers.fetch({ request: new Request(url, { mode: 'no-cors' }), respondWith: (p) => { answer2 = p; } });
  assert.equal((await answer2).type, 'opaque');
});
