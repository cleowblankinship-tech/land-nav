// Leaflet basemaps shared by setup and results screens (global `L`).
import { removeHatch } from './hatch.js';
import { store } from './store.js';

/**
 * OpenStreetMap based tiles that can hide the red hatch drawn over military land. Each tile is
 * loaded with cross-origin access, cleaned on a canvas, and drawn. If the tile server does not
 * allow that, the tile is shown as it is (with the hatch) and we stop trying.
 */
/** 'working' or 'blocked', announced once per change so the page can say what is happening. */
function setHatchState(state) {
  if (L.TileLayer.hatchState === state) return;
  L.TileLayer.hatchState = state;
  document.dispatchEvent(new CustomEvent('hatchstate', { detail: state }));
}

function makeCleanTileLayer() {
  return L.TileLayer.extend({
    createTile(coords, done) {
      const size = this.getTileSize();
      const canvas = document.createElement('canvas');
      canvas.width = size.x;
      canvas.height = size.y;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const url = this.getTileUrl(coords);
      const plain = () => {
        const img = new Image();
        img.onload = () => { ctx.drawImage(img, 0, 0, size.x, size.y); done(null, canvas); };
        img.onerror = () => done(new Error('tile failed'), canvas);
        img.src = url;
      };
      if (!this.options.hideHatch || L.TileLayer.noCors) { plain(); return canvas; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.drawImage(img, 0, 0, size.x, size.y);
        try {
          const data = ctx.getImageData(0, 0, size.x, size.y);
          removeHatch(data);
          ctx.putImageData(data, 0, 0);
          setHatchState('working');
        } catch { setHatchState('blocked'); /* canvas not readable: leave the tile as drawn */ }
        done(null, canvas);
      };
      img.onerror = () => { L.TileLayer.noCors = true; setHatchState('blocked'); plain(); }; // server refused cross-origin use
      img.src = url;
      return canvas;
    },
  });
}

export function makeBases() {
  const Clean = makeCleanTileLayer();
  const hideHatch = store.get('ln.hideHatch', true);
  return {
    'OpenTopoMap': new Clean('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, hideHatch, attribution: '© OpenStreetMap, SRTM · OpenTopoMap (CC-BY-SA)' }),
    'USGS Topo': L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, attribution: 'USGS' }),
    'Clean terrain (hillshade only)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}', { maxZoom: 17, maxNativeZoom: 16, attribution: 'Esri' }),
    'Esri USA Topo (old scans)': L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/USA_Topo_Maps/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, maxNativeZoom: 15, attribution: 'Esri, USGS' }),
    'OpenStreetMap': new Clean('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, hideHatch, attribution: '© OpenStreetMap' }),
    'USGS Imagery': L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, attribution: 'USGS' }),
  };
}
