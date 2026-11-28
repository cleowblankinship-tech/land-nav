# Land Nav

A land-navigation practice app. The course setter generates points inside an area; the
navigator plots them on a paper map, walks to them with map/protractor/compass, and the
phone's GPS only *confirms* a find. Static site, no backend, no accounts. Works offline.

## Pages

| Page | Who | What |
|---|---|---|
| `setup.html` | course setter | boundary (OSM/Overpass or hand-drawn), start point, point generation, lane card, share link, printable MGRS-grid map |
| `card.html#…` | navigator | printable lane card (no map): start + P1–Pn MGRS, IDs, time limit |
| `run.html#…` | navigator | plan, then clock and check-ins (no map, no position), then results and reveal map. Practice mode on the plan screen shows live distance and bearing, unscored |
| `printmap.html` | course setter | exact scale 1:25,000 print sheets with a 1 km MGRS grid, 100 m edge ticks, scale bar, 100 mm calibration line and G-M angle. Multiple overlapping sheets for big areas. No course points |
| `score.html` | either | score a GPX file (Strava/Garmin) against a course |

## Topography

* **Map layers** in Build a course draws contour lines (5 m, 10 m, 20 m or 40 ft) and a trails and roads layer over any basemap.
  Contours are computed in the browser from free terrain tiles (marching squares), so they get finer as you zoom in; trails come from OpenStreetMap.
* **More trail sources:** USGS National Map and Forest Service trails are queried live and drawn next to OpenStreetMap (brown, purple dotted, green dashed). They also count as reachable ground for the Stay near trails filter, and can be added to the print sheets. The status line shows how many each source returned or why one failed.
* The basemap menu also has **Esri USA Topo (old scans)**: scanned paper USGS quads, so it carries contours and trails but looks grainy up close. For crisp lines use **Clean terrain** with the Map layers contours and trails, or **USGS Topo**.
* The 1:25,000 print sheets can include the same contours (with index labels) and trails as vector lines, with or without a base map.
* Military land: a base polygon (`landuse=military`) is not treated as off limits, but mapped ranges and danger areas are avoided.
  Live fire ranges and training areas are only avoided where OpenStreetMap maps them. Check with Range Control before using a real installation.

## Military hatch

OpenTopoMap and OpenStreetMap draw military land with red diagonal hatching, which hides terrain. The app loads each map tile,
finds the pink-red hatch pixels (not orange roads, brown contours or water) and fills them in from the pixels around them.
It is on by default (Map layers, **Hide red military hatch**) and also applies to the print sheets. It needs the tile server
to allow cross-origin image use; if a server refuses, the tile is shown as it is.

## Private map (your own PDF, never uploaded)

In Build a course, **Map layers**, **Private map** lets you add a georeferenced PDF (a GeoPDF, such as an installation map).
The app reads the map coordinates inside the file, cuts the map into image pieces and keeps them in this browser's
IndexedDB on the device you used. Nothing is sent to a server or to GitHub, it is not in the repository, and it is not
printed or shared by the app. **Remove** deletes it from that device; clearing site data does too. Add it again on each device.
Use only maps you are allowed to hold. PDF files are in `.gitignore` so a map cannot be committed by accident.
The PDF reader (pdf.js) is vendored in `vendor/` and only loads when you add a map.

## How check-in works

Tap **Check in**: the phone collects GPS fixes for ~8–15 s, averages them (inverse-variance
weighted, outliers dropped) and compares to every point not yet found.
Within the radius → FOUND. Otherwise → "No point here" (never distance or direction).
If accuracy is worse than the radius the app says so; a poor-accuracy *miss* is logged as
inconclusive rather than a miss.

## Develop

```sh
npm install
npm test          # unit tests (MGRS, distance, generator, OSM parsing, check-in, GPX, SW manifest)
npm run serve     # http://localhost:8080  (localhost is a secure context, so GPS works)
npm run vendor    # re-copy leaflet / mgrs / proj4 from node_modules into vendor/
```

`vendor/` is committed on purpose so the deployed site needs no build step and no CDN.

## Deploy to GitHub Pages

1. Merge this work into `main` (the workflow deploys on pushes to `main`).
2. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The repo must be **public** on a free GitHub plan (private-repo Pages needs a paid plan).
4. Push/merge to `main` (or **Actions → Test and deploy → Run workflow**). The site appears at
   `https://<user>.github.io/land-nav/`.
5. On the phone, open the site over HTTPS, then *Share → Add to Home Screen* (iOS) or
   *⋮ → Install app* (Android). Open it once online so it can cache itself.

## Data & attribution

Boundaries, water, buildings, trails etc. come from OpenStreetMap via the Overpass API.
Elevation: terrain tiles hosted on AWS Open Data (Mapzen Terrain Tiles). Basemaps: OpenTopoMap, USGS The National Map, OpenStreetMap. These are fine for personal
practice use; don't hammer them. MGRS conversion uses the [`mgrs`](https://www.npmjs.com/package/mgrs)
package; the UTM grid overlay uses `proj4`; maps use Leaflet.

## Known limits

* OSM coverage varies. Points are checked against *mapped* water/buildings/cliffs/private
  land; unmapped hazards can still occur — eyeball the generated course on the topo map
  before handing it over.
* Slope filter (default: avoid > 25°) uses free AWS terrain tiles (Terrarium, ~7 m/px at zoom 14),
  which is good for steep hillsides but not for small rock bands or gullies. Each point's
  elevation and slope are shown in the point list.
* Phone browsers may throttle GPS in the background; the app holds a screen wake lock, but
  a watch/GPX backup is still the safety net.
* Course links are only lightly obfuscated (XOR + base64url in the `#` fragment).
