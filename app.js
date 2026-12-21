'use strict';
/* Bergkarte – Offline-Topokarte für die Alpen */
(() => {
  // ---------- Konstanten ----------
  const OFM_TILEJSON = 'https://tiles.openfreemap.org/planet';
  const OFM_FONTS = 'https://tiles.openfreemap.org/fonts/';
  const DEM_PREFIX = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/';
  const DEM_URL = DEM_PREFIX + '{z}/{x}/{y}.png';
  const KEY = 'https://bergkarte.local/';
  const C_OFF = 'bk-offline-v1', C_SEEN = 'bk-seen-v1';
  const VMAX = 14, DMAX = 12, MAX_TILES = 25000;
  const FONTS = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'];
  const FONT_RANGES = ['0-255', '256-511', '8192-8447'];
  const ACC = '#ff5a1f';
  const PRESETS = [
    { n: 'Innsbruck & Nordkette', b: [11.25, 47.22, 11.52, 47.36] },
    { n: 'Stubaier Alpen', b: [11.05, 46.95, 11.40, 47.15] },
    { n: 'Ötztal', b: [10.80, 46.75, 11.10, 47.05] },
    { n: 'Zugspitze & Wetterstein', b: [10.90, 47.36, 11.20, 47.49] },
    { n: 'Zillertal', b: [11.70, 47.00, 12.05, 47.30] },
    { n: 'Großglockner', b: [12.55, 47.00, 12.85, 47.15] },
  ];

  const $ = (id) => document.getElementById(id);
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };
  const fmtInt = (n) => Math.round(n).toLocaleString('de-DE');
  const fmtMb = (b) => b >= 1e9 ? (b / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' GB'
    : (b / 1e6).toLocaleString('de-DE', { maximumFractionDigits: b < 1e7 ? 1 : 0 }) + ' MB';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let toastT;
  function toast(msg, ms = 2600) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---------- Kachel-Speicher ----------
  let tileTpl = ls.get('bk-tpl', null);
  const hasCaches = 'caches' in self;
  let offCache = null, seenCache = null;
  const ready = (async () => {
    if (!hasCaches) return;
    try { offCache = await caches.open(C_OFF); seenCache = await caches.open(C_SEEN); } catch (e) { offCache = seenCache = null; }
  })();
  let seenCount = ls.get('bk-seen-n', 0);

  const _fetch = window.fetch.bind(window);
  async function netFetch(url, signal, ms = 12000, opts = {}) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    const onAbort = () => ac.abort();
    if (signal) { if (signal.aborted) ac.abort(); signal.addEventListener('abort', onAbort); }
    try { return await _fetch(url, { ...opts, signal: ac.signal, mode: 'cors', credentials: 'omit' }); }
    finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); }
  }

  function remoteUrl(kind, a, b, c) {
    if (kind === 'omt') return tileTpl ? tileTpl.replace('{z}', a).replace('{x}', b).replace('{y}', c) : null;
    if (kind === 'dem') return `${DEM_PREFIX}${a}/${b}/${c}.png`;
    if (kind === 'font') return `${OFM_FONTS}${encodeURIComponent(a)}/${b}.pbf`;
    return null;
  }
  const keyOf = (kind, a, b, c) => kind === 'font' ? `${KEY}font/${encodeURIComponent(a)}/${b}` : `${KEY}${kind}/${a}/${b}/${c}`;
  const OZ = 11; // Raster für Wegdetails (ca. 13 × 13 km)

  async function cached(key) {
    await ready;
    if (!offCache) return null;
    try { return (await offCache.match(key)) || (await seenCache.match(key)) || null; } catch (e) { return null; }
  }

  async function remember(key, buf, type) {
    if (!seenCache) return;
    try {
      await seenCache.put(key, new Response(buf, { headers: { 'content-type': type || 'application/octet-stream' } }));
      if (++seenCount > 8000) {
        await caches.delete(C_SEEN); seenCache = await caches.open(C_SEEN); seenCount = 0;
      }
      if (seenCount % 25 === 0) ls.set('bk-seen-n', seenCount);
    } catch (e) { /* Speicher voll o. Ä. */ }
  }

  async function loadTile(kind, a, b, c, signal) {
    const key = keyOf(kind, a, b, c);
    const hit = await cached(key);
    if (hit) return hit.arrayBuffer();
    const url = remoteUrl(kind, a, b, c);
    if (!url || navigator.onLine === false) return null;
    try {
      const r = await netFetch(url, signal);
      if (!r.ok) return null;
      const buf = await r.arrayBuffer();
      remember(key, buf.slice(0), r.headers.get('content-type'));
      return buf;
    } catch (e) {
      if (signal && signal.aborted) throw e;
      return null;
    }
  }

  // Vektor-Kacheln
  maplibregl.addProtocol('bkv', async (p, ac) => {
    const [z, x, y] = p.url.slice(6).split('/').map((s) => parseInt(s, 10));
    const buf = await loadTile('omt', z, x, y, ac && ac.signal);
    return { data: buf || new ArrayBuffer(0) };
  });
  // Schriften für Beschriftungen
  maplibregl.addProtocol('bkf', async (p, ac) => {
    const rest = p.url.slice(6);
    const i = rest.lastIndexOf('/');
    const stack = decodeURIComponent(rest.slice(0, i)).split(',')[0];
    const range = rest.slice(i + 1).replace('.pbf', '');
    const buf = await loadTile('font', stack, range, 0, ac && ac.signal);
    return { data: buf || new ArrayBuffer(0) };
  });
  // Höhen-Kacheln: das Höhenlinien-Plugin holt sie per fetch – wir leiten über den Speicher um
  window.fetch = function (input, init) {
    const u = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (u.startsWith(DEM_PREFIX)) {
      const m = u.slice(DEM_PREFIX.length).match(/^(\d+)\/(\d+)\/(\d+)\.png/);
      if (m) {
        return loadTile('dem', +m[1], +m[2], +m[3], init && init.signal).then((buf) => buf
          ? new Response(buf, { status: 200, headers: { 'content-type': 'image/png' } })
          : new Response(null, { status: 404, statusText: 'offline' }));
      }
    }
    return _fetch(input, init);
  };

  const demSource = new mlcontour.DemSource({
    url: DEM_URL, encoding: 'terrarium', maxzoom: DMAX, worker: false, cacheSize: 160, timeoutMs: 15000,
  });
  demSource.setupMaplibre(maplibregl);

  // Höhe an einem Punkt (aus den Höhendaten, funktioniert auch offline)
  const lon2fx = (lon, z) => (lon + 180) / 360 * 2 ** z;
  const lat2fy = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z; };
  async function elevAt(lng, lat, zz) {
    const z = zz || DMAX, fx = lon2fx(lng, z), fy = lat2fy(lat, z);
    const x = Math.floor(fx), y = Math.floor(fy);
    try {
      const t = await demSource.getDemTile(z, x, y);
      const w = t.width, h = t.height;
      const px = Math.min(w - 1.001, Math.max(0, (fx - x) * w - 0.5)), py = Math.min(h - 1.001, Math.max(0, (fy - y) * h - 0.5));
      const x0 = Math.floor(px), y0 = Math.floor(py), dx = px - x0, dy = py - y0;
      const g = (xx, yy) => t.data[yy * w + xx];
      const v = g(x0, y0) * (1 - dx) * (1 - dy) + g(x0 + 1, y0) * dx * (1 - dy) + g(x0, y0 + 1) * (1 - dx) * dy + g(x0 + 1, y0 + 1) * dx * dy;
      return isFinite(v) && v > -500 ? v : null;
    } catch (e) { return null; }
  }

  // ---------- Kartenstil ----------
  const COL = {
    bg: '#f3efe4', wood: '#c9ddb4', grass: '#e2ebc8', farm: '#eceadb', wet: '#d6e8e2', rock: '#e3dbcf',
    ice: '#eaf5fc', iceLine: '#74acd3', water: '#9fcbe6', waterLine: '#5f9ec9', contour: '#a0683a',
    path: '#c7341f', track: '#8a6a3c', road: '#ffffff', roadCase: '#b4ab9d', major: '#ffe08a',
    aerial: '#222222', border: '#8b3aa6', text: '#2a2622', halo: 'rgba(250,248,240,0.92)', peak: '#3b2a1a',
  };
  const NAME = ['coalesce', ['get', 'name:de'], ['get', 'name_de'], ['get', 'name']];
  const R = ['Noto Sans Regular'], B = ['Noto Sans Bold'], I = ['Noto Sans Italic'];
  const iz = (pairs) => ['interpolate', ['exponential', 1.5], ['zoom'], ...pairs];

  // Pistenfarben: Blau leicht, Rot mittel, Schwarz schwer, Orange Skiroute
  const PISTE_COL = ['match', ['get', 't'],
    ['d', 'c', 'o', 'p'], ['match', ['get', 'df'], 1, '#2e9e4f', 2, '#1f6fd1', 3, '#d62d20', 4, '#151515', 5, '#151515', 6, '#f08a00', 7, '#7b1fa2', '#5f6f7e'],
    's', '#11946a', 'r', '#8d5a2b', 'n', '#0f9fc0', 'h', '#c7341f', '#5f6f7e'];
  const SKI_DOWN = ['in', ['get', 't'], ['literal', ['d', 'c', 'o', 'p']]];
  const NOT_AREA = ['!=', ['get', 'ar'], 1];
  const IS_P = ['==', ['get', 'k'], 'p'], IS_L = ['==', ['get', 'k'], 'l'];
  const HIDDEN = { visibility: 'none' };
  function skiLayers() {
    const L = (o) => ({ source: 'ski', ...o, layout: { ...HIDDEN, ...(o.layout || {}) } });
    return [
      L({ id: 'ski-area', type: 'fill', filter: ['all', IS_P, ['==', ['get', 'ar'], 1]], paint: { 'fill-color': PISTE_COL, 'fill-opacity': 0.14 } }),
      L({ id: 'ski-case', type: 'line', minzoom: 10, filter: ['all', IS_P, NOT_AREA, SKI_DOWN, ['<', ['get', 'df'], 6]], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': iz([10, 3, 16, 10]), 'line-opacity': 0.9 } }),
      L({ id: 'ski-piste', type: 'line', minzoom: 10, filter: ['all', IS_P, NOT_AREA, SKI_DOWN, ['<', ['get', 'df'], 6]], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': PISTE_COL, 'line-width': iz([10, 1.6, 16, 5.5]) } }),
      L({ id: 'ski-route', type: 'line', minzoom: 10, filter: ['all', IS_P, NOT_AREA, SKI_DOWN, ['>=', ['get', 'df'], 6]],
        paint: { 'line-color': PISTE_COL, 'line-width': iz([10, 1.5, 16, 4.5]), 'line-dasharray': [2, 1.1] } }),
      L({ id: 'ski-tour', type: 'line', minzoom: 11, filter: ['all', IS_P, NOT_AREA, ['==', ['get', 't'], 's']], layout: { 'line-cap': 'round' },
        paint: { 'line-color': PISTE_COL, 'line-width': iz([11, 1.6, 16, 4]), 'line-dasharray': [0.1, 1.9] } }),
      L({ id: 'ski-sled', type: 'line', minzoom: 11, filter: ['all', IS_P, NOT_AREA, ['==', ['get', 't'], 'r']],
        paint: { 'line-color': PISTE_COL, 'line-width': iz([11, 1.5, 16, 4]), 'line-dasharray': [3, 1, 0.8, 1] } }),
      L({ id: 'ski-nordic', type: 'line', minzoom: 11, filter: ['all', IS_P, NOT_AREA, ['==', ['get', 't'], 'n']],
        paint: { 'line-color': PISTE_COL, 'line-width': iz([11, 1.4, 16, 3.5]), 'line-dasharray': [2.5, 1.4] } }),
      L({ id: 'ski-hike', type: 'line', minzoom: 12, filter: ['all', IS_P, NOT_AREA, ['==', ['get', 't'], 'h']], layout: { 'line-cap': 'round' },
        paint: { 'line-color': PISTE_COL, 'line-width': iz([12, 1.4, 16, 3.2]), 'line-dasharray': [0.1, 2.2], 'line-opacity': 0.85 } }),
      L({ id: 'ski-lift-case', type: 'line', minzoom: 10, filter: IS_L, layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': iz([10, 3, 16, 7]), 'line-opacity': 0.9 } }),
      L({ id: 'ski-lift', type: 'line', minzoom: 10, filter: IS_L, layout: { 'line-cap': 'round' }, paint: { 'line-color': '#161616', 'line-width': iz([10, 1.3, 16, 2.6]) } }),
      L({ id: 'ski-lift-arrow', type: 'symbol', minzoom: 12.5, filter: IS_L,
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 140, 'icon-image': 'pfeil', 'icon-size': 0.5, 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } }),
      L({ id: 'ski-hit', type: 'line', minzoom: 11, filter: NOT_AREA, paint: { 'line-color': '#000', 'line-opacity': 0.01, 'line-width': 18 } }),
    ];
  }
  function skiLabels() {
    const L = (o) => ({ ...o, layout: { ...HIDDEN, ...(o.layout || {}) } });
    return [
      L({ id: 'ski-stn', type: 'circle', source: 'skipts', minzoom: 12, filter: ['==', ['get', 'k'], 'stn'],
        paint: { 'circle-radius': iz([12, 3, 16, 6]), 'circle-color': '#ffffff', 'circle-stroke-color': '#161616', 'circle-stroke-width': 2 } }),
      L({ id: 'ski-ref', type: 'symbol', source: 'ski', minzoom: 12.5, filter: ['all', IS_P, NOT_AREA, ['!=', ['get', 'r'], '']],
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 360, 'text-field': ['get', 'r'], 'text-font': B, 'text-size': 10.5, 'text-rotation-alignment': 'viewport', 'text-keep-upright': true },
        paint: { 'text-color': '#ffffff', 'text-halo-color': PISTE_COL, 'text-halo-width': 3 } }),
      L({ id: 'ski-lift-name', type: 'symbol', source: 'ski', minzoom: 12.5, filter: ['all', IS_L, ['!=', ['get', 'n'], '']],
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': B, 'text-size': 11, 'text-offset': [0, -0.95], 'symbol-spacing': 320, 'text-max-angle': 30 },
        paint: { 'text-color': '#161616', 'text-halo-color': COL.halo, 'text-halo-width': 1.6 } }),
      L({ id: 'ski-name', type: 'symbol', source: 'ski', minzoom: 14, filter: ['all', IS_P, NOT_AREA, ['!=', ['get', 'n'], '']],
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': I, 'text-size': 10.5, 'text-offset': [0, 1], 'symbol-spacing': 500, 'text-max-angle': 30 },
        paint: { 'text-color': PISTE_COL, 'text-halo-color': COL.halo, 'text-halo-width': 1.5 } }),
      L({ id: 'ski-areaname', type: 'symbol', source: 'skipts', maxzoom: 14.5, filter: ['==', ['get', 'k'], 'a'],
        layout: { 'text-field': ['get', 'n'], 'text-font': B, 'text-size': iz([9, 11, 14, 14]), 'text-transform': 'uppercase', 'text-letter-spacing': 0.06, 'text-max-width': 9, 'symbol-sort-key': 0 },
        paint: { 'text-color': '#1f5fb0', 'text-halo-color': COL.halo, 'text-halo-width': 2 } }),
    ];
  }

  function buildStyle() {
    const contourUrl = demSource.contourProtocolUrl({
      multiplier: 1,
      thresholds: { 10: [200, 1000], 11: [100, 500], 12: [100, 500], 13: [50, 250], 14: [20, 100], 15: [20, 100] },
      elevationKey: 'ele', levelKey: 'level', contourLayer: 'contours', overzoom: 1,
    });
    const roadW = (b) => {
      const m = (a, p, t, o) => ['match', ['get', 'class'], ['motorway', 'trunk'], a * b, ['primary', 'secondary'], p * b, 'tertiary', t * b, o * b];
      return iz([8, m(1.6, 1.1, 0.6, 0.3), 11, m(3, 2.2, 1.6, 0.6), 16, m(14, 11, 9, 6)]);
    };
    const roadF = ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service']]];
    return {
      version: 8,
      glyphs: 'bkf://{fontstack}/{range}',
      sky: {
        'sky-color': '#7fb7e3', 'horizon-color': '#e6eff4', 'fog-color': '#eef2f2',
        'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.45, 'fog-ground-blend': 0.9, 'atmosphere-blend': 0.45,
      },
      sources: {
        omt: { type: 'vector', tiles: ['bkv://{z}/{x}/{y}'], minzoom: 0, maxzoom: VMAX,
          attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> · <a href="https://openfreemap.org" target="_blank">OpenFreeMap</a>' },
        hs: { type: 'raster-dem', tiles: [demSource.sharedDemProtocolUrl], tileSize: 256, encoding: 'terrarium', maxzoom: DMAX,
          attribution: 'Höhen: Terrain Tiles (Mapzen/AWS)' },
        terrain: { type: 'raster-dem', tiles: [demSource.sharedDemProtocolUrl], tileSize: 256, encoding: 'terrarium', maxzoom: DMAX },
        contours: { type: 'vector', tiles: [contourUrl], maxzoom: 15 },
        // Luftbilder (nur online): weltweit Sentinel-2, dazu sehr scharfe amtliche Luftbilder für Österreich, Bayern und die Schweiz
        'sat-eox': { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 15,
          attribution: 'Sentinel-2 cloudless – <a href="https://s2maps.eu" target="_blank">s2maps.eu</a> by EOX (Copernicus Sentinel 2024)' },
        'sat-ch': { type: 'raster', tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'], tileSize: 256, minzoom: 8, maxzoom: 19,
          bounds: [5.9, 45.8, 10.5, 47.85], attribution: '© swisstopo' },
        'sat-by': { type: 'raster', tiles: ['sat://by/{z}/{x}/{y}'], tileSize: 256, minzoom: 10, maxzoom: 18, bounds: [8.97, 47.27, 13.84, 50.57],
          attribution: 'Luftbild Bayern: Bayerische Vermessungsverwaltung (CC BY 4.0)' },
        'sat-at': { type: 'raster', tiles: ['sat://at/{z}/{x}/{y}'], tileSize: 256, minzoom: 8, maxzoom: 19, bounds: [9.5, 46.37, 17.17, 49.02],
          attribution: 'Luftbild Österreich: <a href="https://basemap.at" target="_blank">basemap.at</a> (CC BY 4.0)' },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': COL.bg } },
        { id: 'sat-eox', type: 'raster', source: 'sat-eox', layout: { visibility: 'none' } },
        { id: 'sat-ch', type: 'raster', source: 'sat-ch', minzoom: 11, layout: { visibility: 'none' } },
        { id: 'sat-by', type: 'raster', source: 'sat-by', minzoom: 12, layout: { visibility: 'none' } },
        { id: 'sat-at', type: 'raster', source: 'sat-at', minzoom: 11, layout: { visibility: 'none' } },
        { id: 'farm', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'farmland'], paint: { 'fill-color': COL.farm } },
        { id: 'grass', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'grass'], paint: { 'fill-color': COL.grass, 'fill-opacity': 0.8 } },
        { id: 'wet', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wetland'], paint: { 'fill-color': COL.wet } },
        { id: 'wood', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': COL.wood } },
        { id: 'rock', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['rock', 'sand']]], paint: { 'fill-color': COL.rock } },
        { id: 'ice', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'ice'], paint: { 'fill-color': COL.ice } },
        { id: 'resid', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']]], paint: { 'fill-color': '#e8e1d8', 'fill-opacity': 0.8 } },
        { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': COL.water } },
        { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 8,
          paint: { 'line-color': COL.waterLine, 'line-width': iz([8, ['match', ['get', 'class'], 'river', 0.8, 0.3], 16, ['match', ['get', 'class'], 'river', 5, 1.6]]) } },
        { id: 'hillshade', type: 'hillshade', source: 'hs',
          paint: { 'hillshade-shadow-color': '#5a4636', 'hillshade-highlight-color': 'rgba(255,255,255,0.5)', 'hillshade-accent-color': '#6b5644', 'hillshade-exaggeration': 0.38, 'hillshade-illumination-direction': 315 } },
        { id: 'slope', type: 'raster', source: 'slope', minzoom: 10, layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.5, 'raster-fade-duration': 0 } },
        { id: 'ice-line', type: 'line', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'ice'], minzoom: 10,
          paint: { 'line-color': COL.iceLine, 'line-width': 0.9, 'line-dasharray': [3, 2] } },
        { id: 'contour', type: 'line', source: 'contours', 'source-layer': 'contours', minzoom: 10,
          paint: { 'line-color': COL.contour, 'line-opacity': ['match', ['get', 'level'], 1, 0.75, 0.45], 'line-width': ['match', ['get', 'level'], 1, 1.1, 0.55] } },
        { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': '#d3c8b8', 'fill-outline-color': '#b9ac9a' } },
        { id: 'border', type: 'line', source: 'omt', 'source-layer': 'boundary', filter: ['all', ['<=', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
          paint: { 'line-color': COL.border, 'line-width': iz([4, 1, 14, 3]), 'line-opacity': 0.65, 'line-dasharray': [4, 2, 1, 2] } },
        { id: 'border4', type: 'line', source: 'omt', 'source-layer': 'boundary', filter: ['==', ['get', 'admin_level'], 4], minzoom: 7,
          paint: { 'line-color': COL.border, 'line-width': 1, 'line-opacity': 0.35, 'line-dasharray': [3, 2] } },
        { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['rail', 'transit']]], minzoom: 9,
          paint: { 'line-color': '#7b7468', 'line-width': iz([9, 0.8, 16, 2.4]) } },
        { id: 'road-case', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: roadF, minzoom: 8,
          layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': COL.roadCase, 'line-width': roadW(1.35) } },
        { id: 'road', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: roadF, minzoom: 8,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], COL.major, COL.road], 'line-width': roadW(1) } },
        { id: 'track', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'track'], minzoom: 11,
          paint: { 'line-color': COL.track, 'line-width': iz([11, 0.8, 16, 2.6]), 'line-dasharray': [3, 1.2] } },
        { id: 'path-halo', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', ['==', ['get', 'class'], 'path'], ['!', ['in', ['get', 'subclass'], ['literal', ['cycleway', 'footway', 'pedestrian']]]]], minzoom: 12,
          paint: { 'line-color': 'rgba(255,255,255,0.55)', 'line-width': iz([12, 2.4, 16, 5]) } },
        { id: 'path', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', ['==', ['get', 'class'], 'path'], ['!', ['in', ['get', 'subclass'], ['literal', ['cycleway', 'footway', 'pedestrian']]]]], minzoom: 11,
          paint: { 'line-color': COL.path, 'line-width': iz([11, 0.9, 16, 2.4]), 'line-dasharray': [2.2, 1.3] } },
        { id: 'aerialway', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'aerialway'], minzoom: 10,
          paint: { 'line-color': COL.aerial, 'line-width': iz([10, 0.8, 16, 1.8]) } },
        { id: 'aerialway-dots', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'aerialway'], minzoom: 13,
          paint: { 'line-color': COL.aerial, 'line-width': 5, 'line-dasharray': [0.3, 12] } },

        // Wegdetails aus OpenStreetMap
        { id: 'trail-case', type: 'line', source: 'trails', minzoom: 11, filter: ['any', ['>', ['get', 's'], 0], ['!=', ['get', 'f'], '']],
          layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.75, 'line-width': iz([11, 2.6, 16, 6.5]) } },
        { id: 'trail', type: 'line', source: 'trails', minzoom: 11, filter: ['all', ['>', ['get', 's'], 0], ['<=', ['get', 's'], 3], ['==', ['get', 'f'], '']],
          paint: { 'line-color': ['match', ['get', 's'], 1, '#1f6fd1', 2, '#d62d20', '#151515'], 'line-width': iz([11, 1.2, 16, 3]), 'line-dasharray': [2.4, 1.1] } },
        { id: 'trail-alpine', type: 'line', source: 'trails', minzoom: 11, filter: ['all', ['>=', ['get', 's'], 4], ['==', ['get', 'f'], '']],
          layout: { 'line-cap': 'round' }, paint: { 'line-color': ['match', ['get', 's'], 4, '#151515', '#7b1fa2'], 'line-width': iz([11, 1.6, 16, 3.6]), 'line-dasharray': [0.1, 1.9] } },
        { id: 'ferrata', type: 'line', source: 'trails', minzoom: 11, filter: ['!=', ['get', 'f'], ''],
          paint: { 'line-color': '#7b1fa2', 'line-width': iz([11, 1.8, 16, 4]), 'line-dasharray': [1, 0.6] } },
        { id: 'trail-hit', type: 'line', source: 'trails', minzoom: 12, paint: { 'line-color': '#000', 'line-opacity': 0.01, 'line-width': 16 } },
        { id: 'trail-warn', type: 'symbol', source: 'trails', minzoom: 14, filter: ['>=', ['get', 'v'], 2],
          layout: { 'symbol-placement': 'line', 'symbol-spacing': 220, 'icon-image': 'warn', 'icon-size': 0.5, 'icon-allow-overlap': false } },
        ...skiLayers(),
        { id: 'regions-line', type: 'line', source: 'regions', paint: { 'line-color': ACC, 'line-width': 2, 'line-opacity': 0.75, 'line-dasharray': [2, 1.5] } },

        { id: 'contour-label', type: 'symbol', source: 'contours', 'source-layer': 'contours', minzoom: 12, filter: ['==', ['get', 'level'], 1],
          layout: { 'symbol-placement': 'line', 'text-field': ['to-string', ['get', 'ele']], 'text-font': R, 'text-size': 10, 'symbol-spacing': 300, 'text-max-angle': 25 },
          paint: { 'text-color': COL.contour, 'text-halo-color': COL.halo, 'text-halo-width': 1.4 } },
        { id: 'water-name', type: 'symbol', source: 'omt', 'source-layer': 'water_name', minzoom: 11,
          layout: { 'text-field': NAME, 'text-font': I, 'text-size': 12 }, paint: { 'text-color': '#2f6f9e', 'text-halo-color': COL.halo, 'text-halo-width': 1.2 } },
        { id: 'waterway-name', type: 'symbol', source: 'omt', 'source-layer': 'waterway', minzoom: 13, filter: ['==', ['get', 'class'], 'river'],
          layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': I, 'text-size': 11 }, paint: { 'text-color': '#2f6f9e', 'text-halo-color': COL.halo, 'text-halo-width': 1.2 } },
        { id: 'road-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13, filter: ['!', ['in', ['get', 'class'], ['literal', ['path', 'aerialway', 'track']]]],
          layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': R, 'text-size': 10.5 }, paint: { 'text-color': '#55504a', 'text-halo-color': COL.halo, 'text-halo-width': 1.3 } },
        { id: 'path-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 14, filter: ['==', ['get', 'class'], 'path'],
          layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': R, 'text-size': 10.5, 'text-offset': [0, -0.8] }, paint: { 'text-color': COL.path, 'text-halo-color': COL.halo, 'text-halo-width': 1.3 } },
        { id: 'aerial-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13, filter: ['==', ['get', 'class'], 'aerialway'],
          layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': I, 'text-size': 10.5, 'text-offset': [0, -0.8] }, paint: { 'text-color': '#222', 'text-halo-color': COL.halo, 'text-halo-width': 1.3 } },
        { id: 'water-poi', type: 'symbol', source: 'omt', 'source-layer': 'poi', minzoom: 14, filter: ['==', ['get', 'subclass'], 'drinking_water'],
          layout: { 'icon-image': 'wasser', 'icon-size': 0.5, 'icon-allow-overlap': false } },
        { id: 'saddle', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 13,
          filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'class'], 'saddle'], ['has', 'name']],
          layout: { 'text-field': ['case', ['has', 'ele'], ['format', NAME, {}, '\n', {}, ['concat', ['to-string', ['get', 'ele']], ' m'], { 'font-scale': 0.9 }], NAME],
            'text-font': I, 'text-size': 10.5, 'symbol-sort-key': ['get', 'rank'] },
          paint: { 'text-color': '#5b4a3a', 'text-halo-color': COL.halo, 'text-halo-width': 1.4 } },
        { id: 'trail-ref', type: 'symbol', source: 'trails', minzoom: 13.5, filter: ['!=', ['get', 'r'], ''],
          layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['get', 'r'], 'text-font': B, 'text-size': 10, 'text-rotation-alignment': 'viewport', 'text-keep-upright': true },
          paint: { 'text-color': '#fff', 'text-halo-color': ['match', ['get', 's'], 1, '#1f6fd1', 2, '#d62d20', 3, '#151515', 4, '#151515', 0, '#c7341f', '#7b1fa2'], 'text-halo-width': 2.6 } },
        ...skiLabels(),
        { id: 'springs', type: 'symbol', source: 'osmpois', minzoom: 13, filter: ['==', ['get', 'k'], 'spring'],
          layout: { 'icon-image': 'quelle', 'icon-size': 0.5, 'text-field': ['step', ['zoom'], '', 15, ['get', 'name']], 'text-font': I, 'text-size': 10, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#2f6f9e', 'text-halo-color': COL.halo, 'text-halo-width': 1.2 } },
        { id: 'clb', type: 'symbol', source: 'osmpois', minzoom: 11.5, filter: ['==', ['get', 'k'], 'clb'],
          layout: { 'icon-image': ['match', ['get', 'ct'], 'ice', 'kl-eis', 'dry', 'kl-eis', 'gym', 'kl-halle', 'wall', 'kl-halle', 'ferrata', 'kl-steig', 'kl-fels'], 'icon-size': 0.5, 'icon-allow-overlap': false,
            'text-field': ['step', ['zoom'], '', 14, ['get', 'name']], 'text-font': B, 'text-size': 10.5, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#5a2d82', 'text-halo-color': COL.halo, 'text-halo-width': 1.4 } },
        { id: 'sos-pts', type: 'symbol', source: 'osmpois', minzoom: 12, filter: ['==', ['get', 'k'], 'sos'],
          layout: { 'icon-image': 'notruf', 'icon-size': 0.5, 'icon-allow-overlap': true } },
        { id: 'huts', type: 'symbol', source: 'omt', 'source-layer': 'poi', minzoom: 10,
          filter: ['in', ['get', 'subclass'], ['literal', ['alpine_hut', 'wilderness_hut']]],
          layout: { 'icon-image': 'huette', 'icon-size': 0.5, 'icon-allow-overlap': true, 'text-field': ['step', ['zoom'], '', 12, NAME],
            'text-font': B, 'text-size': 11.5, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true, 'symbol-sort-key': ['get', 'rank'] },
          paint: { 'text-color': '#9b2716', 'text-halo-color': COL.halo, 'text-halo-width': 1.5 } },
        { id: 'shelter', type: 'symbol', source: 'osmpois', minzoom: 13, filter: ['==', ['get', 'k'], 'shelter'],
          layout: { 'icon-image': 'huette', 'icon-size': 0.36, 'text-field': ['step', ['zoom'], '', 15, ['get', 'name']], 'text-font': R, 'text-size': 10, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#9b2716', 'text-halo-color': COL.halo, 'text-halo-width': 1.3, 'icon-opacity': 0.85 } },
        { id: 'peaks', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 8,
          filter: ['all', ['==', ['geometry-type'], 'Point'], ['in', ['get', 'class'], ['literal', ['peak', 'volcano']]]],
          layout: { 'icon-image': 'gipfel', 'icon-size': 0.5, 'icon-allow-overlap': false,
            'text-field': ['case', ['has', 'ele'], ['format', NAME, {}, '\n', {}, ['concat', ['to-string', ['get', 'ele']], ' m'], { 'font-scale': 0.85, 'text-font': ['literal', R] }], NAME],
            'text-font': B, 'text-size': iz([9, 10.5, 15, 12.5]), 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-optional': true, 'symbol-sort-key': ['get', 'rank'] },
          paint: { 'text-color': COL.peak, 'text-halo-color': COL.halo, 'text-halo-width': 1.6 } },
        { id: 'place', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet', 'suburb', 'isolated_dwelling']]],
          layout: { 'text-field': NAME, 'text-font': R,
            'text-size': ['match', ['get', 'class'], 'city', 17, 'town', 14.5, 'village', 12.5, 11], 'symbol-sort-key': ['get', 'rank'], 'text-padding': 4 },
          paint: { 'text-color': COL.text, 'text-halo-color': COL.halo, 'text-halo-width': 1.8 } },

        // Tour + Standort (Quellen kommen nach dem Laden dazu)
        { id: 'trk-case', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': iz([8, 5, 16, 10]), 'line-opacity': 0.9 } },
        { id: 'trk', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['coalesce', ['get', 'col'], ACC], 'line-width': iz([8, 3, 16, 6]) } },
        { id: 'trk-pts', type: 'circle', source: 'trackpts', paint: { 'circle-radius': 7, 'circle-color': ['match', ['get', 't'], 'start', '#1e9e5a', 'end', '#222', '#fff'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } },
        { id: 'trk-wpt', type: 'symbol', source: 'trackpts', filter: ['==', ['get', 't'], 'wpt'],
          layout: { 'text-field': ['get', 'name'], 'text-font': B, 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#c13d0d', 'text-halo-color': COL.halo, 'text-halo-width': 1.5 } },
        { id: 'spur', type: 'line', source: 'spur', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2f86d6', 'line-width': 3, 'line-dasharray': [1, 1.6] } },
        { id: 'spur-pts', type: 'circle', source: 'spurpts', paint: { 'circle-radius': 4, 'circle-color': '#2f86d6', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
        { id: 'plan-glow', type: 'line', source: 'plan', filter: ['all', ['!=', ['get', 'm'], 'l'], ['to-boolean', ['get', 'col']]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ACC, 'line-width': iz([8, 10, 16, 18]), 'line-opacity': 0.45, 'line-blur': 2 } },
        { id: 'plan-case', type: 'line', source: 'plan', filter: ['!=', ['get', 'm'], 'l'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': iz([8, 6, 16, 11]), 'line-opacity': 0.95 } },
        { id: 'plan', type: 'line', source: 'plan', filter: ['!=', ['get', 'm'], 'l'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['coalesce', ['get', 'col'], ACC], 'line-width': iz([8, 3.5, 16, 6.5]) } },
        { id: 'plan-line', type: 'line', source: 'plan', filter: ['==', ['get', 'm'], 'l'], layout: { 'line-cap': 'round' }, paint: { 'line-color': ['coalesce', ['get', 'col'], ACC], 'line-width': iz([8, 2.5, 16, 4.5]), 'line-dasharray': [1.2, 1.4] } },
        { id: 'plan-arrow', type: 'symbol', source: 'plan', minzoom: 11,
          layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': 'pfeilw', 'icon-size': 0.42, 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } },
        { id: 'cursor', type: 'circle', source: 'cursor', paint: { 'circle-radius': 8, 'circle-color': ACC, 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } },
        { id: 'me-acc', type: 'fill', source: 'meacc', paint: { 'fill-color': '#2f86d6', 'fill-opacity': 0.14 } },
        { id: 'me-acc-line', type: 'line', source: 'meacc', paint: { 'line-color': '#2f86d6', 'line-opacity': 0.5, 'line-width': 1 } },
        { id: 'me-cone', type: 'symbol', source: 'me', filter: ['has', 'h'],
          layout: { 'icon-image': 'kegel', 'icon-size': 0.5, 'icon-rotate': ['get', 'h'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } },
        { id: 'me', type: 'circle', source: 'me', paint: { 'circle-radius': 8, 'circle-color': '#2f86d6', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3, 'circle-pitch-alignment': 'map' } },
      ],
    };
  }

  const EMPTY = { type: 'FeatureCollection', features: [] };
  const srcData = {};
  let mini = null;
  function setSrc(id, data) {
    srcData[id] = data;
    if (map && map.getSource(id)) map.getSource(id).setData(data);
    if (mini && mini.getSource(id)) mini.getSource(id).setData(data);
  }
  function addRuntimeSources(style) {
    for (const id of ['track', 'trackpts', 'cursor', 'me', 'meacc', 'regions', 'trails', 'osmpois', 'spur', 'spurpts', 'ski', 'skipts', 'plan']) style.sources[id] = { type: 'geojson', data: EMPTY };
    style.sources.slope = { type: 'raster', tiles: ['slope://{z}/{x}/{y}'], tileSize: 256, minzoom: 10, maxzoom: DMAX };
    return style;
  }

  // Symbole zeichnen (keine externen Bilder nötig → offline)
  function icon(size, draw) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d'); draw(g, size);
    return g.getImageData(0, 0, size, size);
  }
  function addIcons(map) {
    if (map.hasImage('gipfel')) return;
    map.addImage('gipfel', icon(36, (g, s) => {
      g.beginPath(); g.moveTo(s / 2, 5); g.lineTo(s - 5, s - 7); g.lineTo(5, s - 7); g.closePath();
      g.fillStyle = COL.peak; g.strokeStyle = '#fff'; g.lineWidth = 3; g.lineJoin = 'round'; g.stroke(); g.fill();
    }), { pixelRatio: 1 });
    map.addImage('huette', icon(44, (g, s) => {
      g.lineJoin = 'round';
      g.beginPath(); g.moveTo(s / 2, 4); g.lineTo(s - 5, s / 2); g.lineTo(s - 9, s / 2); g.lineTo(s - 9, s - 5); g.lineTo(9, s - 5); g.lineTo(9, s / 2); g.lineTo(5, s / 2); g.closePath();
      g.fillStyle = '#c7341f'; g.strokeStyle = '#fff'; g.lineWidth = 3.5; g.stroke(); g.fill();
      g.fillStyle = '#fff'; g.fillRect(s / 2 - 4, s - 15, 8, 10);
    }), { pixelRatio: 1 });
    map.addImage('wasser', icon(28, (g, s) => {
      g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 3, 0, 7); g.fillStyle = '#2f86d6'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.fill();
      g.beginPath(); g.moveTo(s / 2, 7); g.quadraticCurveTo(s / 2 + 6, s / 2 + 2, s / 2, s - 8); g.quadraticCurveTo(s / 2 - 6, s / 2 + 2, s / 2, 7); g.fillStyle = '#fff'; g.fill();
    }), { pixelRatio: 1 });
    map.addImage('quelle', icon(28, (g, s) => {
      g.beginPath(); g.moveTo(s / 2, 3); g.quadraticCurveTo(s - 3, s / 2 + 2, s / 2, s - 3); g.quadraticCurveTo(3, s / 2 + 2, s / 2, 3);
      g.fillStyle = '#2f86d6'; g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.stroke(); g.fill();
    }), { pixelRatio: 1 });
    map.addImage('warn', icon(30, (g, s) => {
      g.beginPath(); g.moveTo(s / 2, 3); g.lineTo(s - 3, s - 4); g.lineTo(3, s - 4); g.closePath();
      g.fillStyle = '#ffcc1a'; g.strokeStyle = '#151515'; g.lineWidth = 2; g.lineJoin = 'round'; g.fill(); g.stroke();
      g.fillStyle = '#151515'; g.fillRect(s / 2 - 1.5, 11, 3, 8); g.fillRect(s / 2 - 1.5, 21, 3, 3);
    }), { pixelRatio: 1 });
    map.addImage('notruf', icon(30, (g, s) => {
      g.fillStyle = '#d61f1f'; g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.beginPath(); g.roundRect ? g.roundRect(3, 3, s - 6, s - 6, 5) : g.rect(3, 3, s - 6, s - 6); g.fill(); g.stroke();
      g.fillStyle = '#fff'; g.fillRect(s / 2 - 2.5, 8, 5, s - 16); g.fillRect(8, s / 2 - 2.5, s - 16, 5);
    }), { pixelRatio: 1 });
    const kl = (bg, draw) => icon(34, (g, s) => { g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 2.5, 0, 7); g.fillStyle = bg; g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.fill(); g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round'; draw(g, s); });
    map.addImage('kl-fels', kl('#6b3fa0', (g) => { g.beginPath(); g.moveTo(9, 24); g.lineTo(14, 11); g.lineTo(18, 17); g.lineTo(21, 9); g.lineTo(26, 24); g.closePath(); g.fill(); }), { pixelRatio: 1 });
    map.addImage('kl-halle', kl('#6b3fa0', (g) => { g.beginPath(); g.moveTo(9, 25); g.lineTo(9, 14); g.lineTo(17, 8); g.lineTo(25, 14); g.lineTo(25, 25); g.stroke(); for (const [x, y] of [[14, 15], [20, 18], [15, 21]]) { g.beginPath(); g.arc(x, y, 1.6, 0, 7); g.fill(); } }), { pixelRatio: 1 });
    map.addImage('kl-eis', kl('#1f7fc4', (g) => { g.beginPath(); g.moveTo(11, 9); g.lineTo(23, 25); g.moveTo(23, 9); g.lineTo(11, 25); g.stroke(); g.beginPath(); g.moveTo(9, 11); g.lineTo(13, 8); g.moveTo(25, 11); g.lineTo(21, 8); g.stroke(); }), { pixelRatio: 1 });
    map.addImage('kl-steig', kl('#7b1fa2', (g) => { g.beginPath(); g.moveTo(10, 25); g.lineTo(13, 19); g.lineTo(17, 17); g.lineTo(20, 12); g.lineTo(25, 9); g.stroke(); g.setLineDash([2, 3]); g.beginPath(); g.moveTo(11, 22); g.lineTo(24, 12); g.stroke(); }), { pixelRatio: 1 });
    map.addImage('pfeil', icon(28, (g, s) => {
      g.beginPath(); g.moveTo(7, 6); g.lineTo(21, 14); g.lineTo(7, 22); g.lineTo(10, 14); g.closePath();
      g.fillStyle = '#161616'; g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.lineJoin = 'round'; g.stroke(); g.fill();
    }), { pixelRatio: 1 });
    map.addImage('pfeilw', icon(28, (g, s) => {
      g.beginPath(); g.moveTo(8, 7); g.lineTo(20, 14); g.lineTo(8, 21); g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke();
      g.lineWidth = 3.2; g.strokeStyle = '#fff'; g.stroke();
    }), { pixelRatio: 1 });
    map.addImage('kegel', icon(120, (g, s) => {
      const grd = g.createRadialGradient(s / 2, s / 2, 4, s / 2, s / 2, s / 2);
      grd.addColorStop(0, 'rgba(47,134,214,0.55)'); grd.addColorStop(1, 'rgba(47,134,214,0)');
      g.fillStyle = grd; g.beginPath(); g.moveTo(s / 2, s / 2); g.arc(s / 2, s / 2, s / 2, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55); g.closePath(); g.fill();
    }), { pixelRatio: 1 });
  }

  // ---------- Karte starten ----------
  let map;
  const view = ls.get('bk-view', { c: [11.39, 47.27], z: 11.2 });

  async function start() {
    await ready;
    if (navigator.onLine !== false) {
      try {
        const r = await netFetch(OFM_TILEJSON, null, 7000);
        const j = await r.json();
        if (j && j.tiles && j.tiles[0]) { tileTpl = j.tiles[0]; ls.set('bk-tpl', tileTpl); }
      } catch (e) { /* offline → gespeicherte Vorlage */ }
    }
    if (!tileTpl) $('splashTxt').textContent = 'Kein Netz – beim allerersten Start brauchst du einmal Internet.';

    setTimeout(() => { const s = $('splash'); if (s && map) { s.style.opacity = 0; setTimeout(() => s.remove(), 450); } }, 8000);
    try {
    map = new maplibregl.Map({
      container: 'map', style: addRuntimeSources(buildStyle()), center: view.c, zoom: view.z,
      maxZoom: 17.5, maxPitch: 85, attributionControl: false, fadeDuration: 120, dragRotate: true,
      canvasContextAttributes: { antialias: true },
    });
    } catch (e) {
      $('splashTxt').textContent = 'Die Karte kann hier nicht starten (3D-Grafik/WebGL fehlt). Öffne die App bitte in Safari auf dem iPhone.';
      return;
    }
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 90 }), 'bottom-left');
    map.on('styleimagemissing', () => { if (!map.hasImage('gipfel')) addIcons(map); });
    map.on('error', (e) => { if (window.__bkDebug !== false) console.warn('karte:', e && e.error && e.error.message); });
    map.on('load', () => {
      if (!map.hasImage('gipfel')) addIcons(map);
      drawRegions(); loadOsmForView(); updateSun();
      const tid = ls.get('bk-active-tour', null);
      if (tid) { const t = tours().find((x) => x.id === tid); if (t) showTour(t, false); }
      navResume(); remindOld();
      if (ls.get('bk-news', 0) < APP_VER) setTimeout(() => setSheet('sNews'), 900);
      if (ls.get('bk-sat', false) && navigator.onLine !== false) setSat(true, true);
      if (ls.get('bk-ski', false)) setTimeout(() => setSki(true), 50);
      const at = document.querySelector('.maplibregl-ctrl-attrib'); if (at) at.classList.remove('maplibregl-compact-show');
      setTimeout(() => { $('splash').style.opacity = 0; setTimeout(() => $('splash').remove(), 450); }, 250);
    });
    setTimeout(() => { const s = $('splash'); if (s) { s.style.opacity = 0; setTimeout(() => s.remove(), 450); } }, 6000);
    map.on('moveend', () => { loadOsmForView(); if (!lastPos) updateSun(); });
    map.on('moveend', () => { const c = map.getCenter(); ls.set('bk-view', { c: [+c.lng.toFixed(5), +c.lat.toFixed(5)], z: +map.getZoom().toFixed(2) }); });
    map.on('rotate', northIcon); map.on('pitch', northIcon);
    map.on('dragstart', () => { if (follow) { follow = false; locBtn(); } });
    map.on('move', () => { if (selecting) estimateSoon(); });
    setupTaps();
  }

  // ---------- Was ist neu ----------
  const APP_VER = 20261221;
  function newsDone() { ls.set('bk-news', APP_VER); }
  $('newsSki').onclick = () => { newsDone(); setSheet(null); setSki(true); if (map && map.getZoom() < 12.5) { map.flyTo({ center: [11.300, 47.190], zoom: 13.4, duration: 1200 }); setTimeout(() => toast('Beispiel: Skigebiet Axamer Lizum – tipp auf einen Lift oder eine Piste', 4500), 300); } };
  $('newsPlan').onclick = () => { newsDone(); planOpen({}); };
  $('newsCam').onclick = () => { newsDone(); setSheet(null); arOpen(); };
  $('newsTrain').onclick = () => { newsDone(); setSheet('sTrain'); };
  $('newsOk').onclick = () => { newsDone(); setSheet(null); };

  // ---------- Online/Offline ----------
  function netState() {
    const on = navigator.onLine !== false;
    $('net').classList.toggle('off', !on);
    $('netTxt').textContent = on ? 'Online' : 'Offline';
    try { if (osmBusy) $('netTxt').textContent += ' · Wegdaten …'; } catch (e) { /* noch nicht bereit */ }
  }
  addEventListener('online', netState); addEventListener('offline', netState); netState();

  // ---------- Buttons rechts ----------
  let is3d = false;
  $('b3d').onclick = () => {
    if (!map) return;
    is3d = !is3d;
    $('b3d').classList.toggle('on', is3d);
    if (is3d) { map.setTerrain({ source: 'terrain', exaggeration: 1.25 }); map.easeTo({ pitch: 64, duration: 1000 }); toast('3D an – mit zwei Fingern drehen und kippen'); }
    else { map.setTerrain(null); map.easeTo({ pitch: 0, duration: 700 }); }
  };
  function northIcon() {
    const s = $('bNorth').firstElementChild; s.style.transform = `rotate(${-map.getBearing()}deg)`;
    $('bNorth').classList.toggle('hide', Math.abs(map.getBearing()) < 0.5 && map.getPitch() < 1);
  }
  $('bNorth').onclick = () => map && map.easeTo({ bearing: 0, pitch: is3d ? map.getPitch() : 0, duration: 600 });

  // ---------- GPS ----------
  let watchId = null, follow = false, lastPos = null, heading = null, compassOn = false;
  function locBtn() {
    const b = $('bLoc');
    b.classList.toggle('on', watchId != null && follow);
    b.classList.toggle('half', watchId != null && !follow);
  }
  function circlePoly(lng, lat, r) {
    const pts = [], k = 64, dLat = r / 111320, dLng = r / (111320 * Math.cos(lat * Math.PI / 180));
    for (let i = 0; i <= k; i++) { const a = i / k * 2 * Math.PI; pts.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]); }
    return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] }, properties: {} };
  }
  function drawMe() {
    if (!map || !lastPos || !map.getSource('me')) return;
    const { longitude: lng, latitude: lat, accuracy } = lastPos.coords;
    const props = {}; if (heading != null) props.h = heading;
    setSrc('me', { type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: props });
    setSrc('meacc', circlePoly(lng, lat, Math.min(accuracy || 0, 2000)));
  }
  let hudSeq = 0;
  const skiDay = ls.get('bk-skiday', { d: '', max: 0 });
  async function updateHud() {
    if (!lastPos) return;
    const c = lastPos.coords, seq = ++hudSeq;
    const gps = c.altitude != null && isFinite(c.altitude) ? c.altitude : null;
    const dem = await elevAt(c.longitude, c.latitude);
    if (seq !== hudSeq) return;
    const main = gps != null ? gps : dem;
    $('hudAlt').textContent = main != null ? fmtInt(main) + ' m' : '– m';
    const parts = [];
    parts.push(gps != null ? 'GPS-Höhe' : 'Höhe aus Karte');
    if (gps != null && dem != null) parts.push('Karte ' + fmtInt(dem) + ' m');
    $('hudSub').textContent = parts.join(' · ');
    $('hudSub').title = '';
    let sub2 = `±${fmtInt(c.accuracy)} m · ${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}`;
    if (skiOn && c.speed != null && isFinite(c.speed)) {
      const kmh = c.speed * 3.6, day = new Date().toDateString();
      if (skiDay.d !== day) { skiDay.d = day; skiDay.max = 0; }
      if (c.accuracy < 30 && kmh < 150) skiDay.max = Math.max(skiDay.max, kmh);
      ls.set('bk-skiday', skiDay);
      sub2 = `${Math.round(kmh)} km/h · heute max. ${Math.round(skiDay.max)} km/h`;
    }
    $('hudSub').innerHTML = esc(parts.join(' · ')) + '<br>' + esc(sub2);
  }
  function onPos(p) {
    const first = !lastPos;
    lastPos = p;
    if (!compassOn && p.coords.heading != null && isFinite(p.coords.heading) && (p.coords.speed || 0) > 0.6) heading = p.coords.heading;
    drawMe(); updateHud();
    if (first) updateSun();
    if (openSheet === 'sSos') renderSos();
    if (nav) navUpdate(p);
    if (ar.open) arPosUpdate(p);
    if (follow && map) {
      const ll = [p.coords.longitude, p.coords.latitude];
      if (first) map.flyTo({ center: ll, zoom: Math.max(map.getZoom(), 14.5), duration: 1200 });
      else map.easeTo({ center: ll, duration: 500 });
    }
  }
  function onPosErr(e) {
    if (e.code === 1) { toast('Standort nicht erlaubt. iPhone: Einstellungen › Datenschutz › Ortungsdienste › Safari-Websites', 5000); stopLoc(); }
    else toast('GPS sucht noch … geh am besten ins Freie');
  }
  const ori = { h: null, beta: null, gamma: null, t: 0 };
  function onOrient(e) {
    if (e.beta != null) { ori.beta = e.beta; ori.gamma = e.gamma; ori.t = Date.now(); }
    let h = null;
    if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) h = 360 - e.alpha;
    if (h == null) return;
    compassOn = true;
    const sh = (h + (screen.orientation && screen.orientation.angle || 0)) % 360;
    ori.h = sh;
    if (heading == null || Math.abs(((sh - heading + 540) % 360) - 180) > 2) { heading = sh; drawMe(); }
  }
  let compassAsked = false;
  async function startCompass() {
    // Lauscher immer anmelden – ohne Erlaubnis kommen einfach keine Werte
    removeEventListener('deviceorientationabsolute', onOrient); removeEventListener('deviceorientation', onOrient);
    addEventListener('deviceorientationabsolute', onOrient);
    addEventListener('deviceorientation', onOrient);
    try {
      if (!compassAsked && typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r === 'granted') compassAsked = true;
      }
    } catch (e) { /* kein Kompass */ }
  }
  let gpsTimer = null;
  function gpsOnce(maxAge) {
    navigator.geolocation.getCurrentPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: maxAge == null ? 10000 : maxAge, timeout: 30000 });
  }
  function gpsStart() {
    startCompass();
    if (ls.get('bk-saver', false)) {
      watchId = -1; gpsOnce(0);
      gpsTimer = setInterval(() => { if (document.visibilityState === 'visible') gpsOnce(); }, 90000);
    } else {
      watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
    }
    $('hud').classList.remove('hide'); $('hudAlt').textContent = '– m'; $('hudSub').textContent = 'GPS sucht …';
  }
  function stopLoc() {
    if (watchId != null && watchId >= 0) navigator.geolocation.clearWatch(watchId);
    clearInterval(gpsTimer); gpsTimer = null;
    watchId = null; follow = false; lastPos = null; heading = null;
    if (map && map.getSource('me')) { setSrc('me', EMPTY); setSrc('meacc', EMPTY); }
    $('hud').classList.add('hide'); locBtn();
  }
  $('bLoc').onclick = () => {
    if (!('geolocation' in navigator)) { toast('Dieses Gerät hat kein GPS'); return; }
    if (watchId == null) {
      follow = true; gpsStart();
    } else if (!follow) {
      follow = true;
      if (lastPos) map.easeTo({ center: [lastPos.coords.longitude, lastPos.coords.latitude], zoom: Math.max(map.getZoom(), 14), duration: 700 });
    } else {
      if (nav) { follow = false; toast('GPS bleibt an, solange die Tour läuft'); } else stopLoc();
    }
    locBtn();
  };

  // ---------- Antippen & lange Drücken ----------
  let popup = null;
  function showPopup(ll, html) {
    if (popup) popup.remove();
    popup = new maplibregl.Popup({ closeButton: true, maxWidth: '260px', offset: 12 }).setLngLat(ll).setHTML(html).addTo(map);
  }
  async function heightPopup(ll) {
    showPopup(ll, `<b>Höhe wird gelesen …</b>`);
    const h = await elevAt(ll.lng, ll.lat);
    const p = popup;
    if (!p) return;
    p.setHTML(`<b>${h != null ? fmtInt(h) + ' m' : 'Keine Höhendaten'}</b><small>${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}</small>${lastPos ? `<small>${fmtDist(dist([lastPos.coords.longitude, lastPos.coords.latitude], [ll.lng, ll.lat]))} von dir</small>` : ''}<div class="row"><button class="btn sm pbtn" data-wx="${ll.lng},${ll.lat}" data-wxn="Gewählter Punkt">Wetter hier</button><button class="btn sm pbtn" data-route="${ll.lng},${ll.lat}">${lastPos ? 'Route hierher' : 'Route ab hier'}</button></div>`);
  }
  function poiPopup(f) {
    const p = f.properties, id = f.layer.id, ll = f.geometry.coordinates;
    const name = p['name:de'] || p.name_de || p.name || '';
    if (id === 'springs') { showPopup(ll, `<b>${esc(name || 'Quelle')}</b><small>Quelle – Wasser vor dem Trinken besser aufbereiten</small>`); return; }
    if (id === 'sos-pts') { showPopup(ll, `<b>Notrufpunkt</b><small>Notruf-Telefon oder Rettungspunkt</small>`); return; }
    if (id === 'trk-wpt') { showPopup(ll, `<b>${esc(p.name || 'Wegpunkt')}</b><small>Wegpunkt deiner Tour</small>`); return; }
    if (id === 'clb') { const o = nearestPoi(ll[0], ll[1], ['clb'], 30) || trainFind(ll[0], ll[1]) || { name, ct: p.ct, x: ll[0], y: ll[1] }; clbPopup(o); return; }
    const kind = id === 'huts' ? 'Hütte' : id === 'shelter' ? 'Unterstand' : id === 'saddle' ? 'Sattel / Joch' : 'Gipfel';
    const rows = [];
    let ele = p.ele;
    if (id === 'huts' || id === 'shelter') {
      const o = nearestPoi(ll[0], ll[1], ['hut', 'whut', 'shelter'], 250, name);
      if (o) {
        if (!ele && o.ele) ele = parseFloat(o.ele);
        if (o.op) rows.push(['Betreiber', esc(o.op)]);
        if (o.oh) rows.push(['Geöffnet', esc(o.oh.replace(/;/g, '; '))]);
        if (o.seas) rows.push(['Saison', esc(o.seas)]);
        if (o.beds) rows.push(['Schlafplätze', esc(o.beds)]);
        if (o.wr) rows.push(['Winterraum', o.wr === 'yes' ? 'ja' + (o.wrc ? ' (' + esc(o.wrc) + ' Plätze)' : '') : o.wr === 'no' ? 'nein' : esc(o.wr)]);
        if (o.phone) rows.push(['Telefon', `<a href="tel:${esc(o.phone.replace(/[^+\d]/g, ''))}">${esc(o.phone)}</a>`]);
        if (o.web) rows.push(['Web', `<a href="${esc(/^https?:/.test(o.web) ? o.web : 'https://' + o.web)}" target="_blank" rel="noopener">Webseite öffnen</a>`]);
      } else if (osmTiles.size === 0 || osmBusy) rows.push(['', 'Details laden noch …']);
    }
    if (id === 'peaks') {
      const o = nearestPoi(ll[0], ll[1], ['peak'], 120, name);
      if (o && o.cross === 'yes') rows.push(['', 'Mit Gipfelkreuz']);
    }
    showPopup(ll, `<b>${esc(name || 'Ohne Namen')}</b><small>${kind}${ele ? ' · ' + fmtInt(ele) + ' m' : ''}</small>
      ${rows.length ? `<table class="pt">${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</table>` : ''}
      <div class="row"><button class="btn sm pbtn" data-wx="${ll[0]},${ll[1]}" data-wxn="${esc(name || kind)}">Wetter hier</button><button class="btn sm pbtn" data-route="${ll[0]},${ll[1]}">${lastPos ? 'Route hierher' : 'Route ab hier'}</button></div>`);
  }
  function trailPopup(fs, ll) {
    const seen = new Set(), items = [];
    for (const f of fs) { const k = f.properties.i; if (seen.has(k)) continue; seen.add(k); items.push(f.properties); if (items.length >= 2) break; }
    const html = items.map((p) => {
      const ti = T_INFO[p.s];
      const head = p.f ? `Klettersteig${p.f !== '?' ? ' ' + esc(p.f) : ''}` : ti ? `${ti[0]} · ${ti[1]}` : 'Weg';
      const lines = [];
      if (p.n || p.r) lines.push(esc([p.r ? 'Weg ' + p.r : '', p.n].filter(Boolean).join(' · ')));
      if (p.ro) lines.push('Route: ' + esc(p.ro));
      if (p.f) lines.push('Klettersteig-Ausrüstung (Gurt, Set, Helm) nötig.');
      else if (ti) lines.push(esc(ti[3]));
      else lines.push('Schwierigkeit nicht eingetragen.');
      if (p.v >= 1) lines.push(`<span class="vw">⚠ ${esc(VIS_TXT[p.v])}</span>`);
      const col = p.f ? '#7b1fa2' : ['#888', '#1f6fd1', '#d62d20', '#151515', '#151515', '#7b1fa2', '#7b1fa2'][p.s] || '#888';
      return `<div class="tp"><b><i class="dotc" style="background:${col}"></i>${head}</b>${lines.map((l) => `<small>${l}</small>`).join('')}</div>`;
    }).join('');
    showPopup(ll, html + '<small class="src">Daten: OpenStreetMap – vor Ort immer selbst einschätzen</small>');
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-wx]');
    if (!b) return;
    const [lng, lat] = b.dataset.wx.split(',').map(Number);
    wxTarget = { lng, lat, label: b.dataset.wxn || 'Gewählter Punkt' };
    if (popup) popup.remove();
    setSheet('sLage');
  });
  function setupTaps() {
    const tapLayers = ['clb', 'peaks', 'huts', 'saddle', 'shelter', 'springs', 'sos-pts', 'trk-wpt'];
    map.on('click', (e) => {
      if (selecting) return;
      if (plan.on) { planTap(e.lngLat); return; }
      const L = (ls2) => ls2.filter((l) => map.getLayer(l));
      const f = map.queryRenderedFeatures(e.point, { layers: L(tapLayers) })[0];
      if (f) { poiPopup(f); return; }
      const bb = [[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]];
      if (skiOn) {
        const near = [[e.point.x - 4, e.point.y - 4], [e.point.x + 4, e.point.y + 4]];
        const sk0 = map.queryRenderedFeatures(near, { layers: L(['ski-hit']) });
        const sk = sk0.length ? sk0 : map.queryRenderedFeatures(bb, { layers: L(['ski-hit']) });
        if (sk.length) {
          // die Linie, die am nächsten am Finger liegt (Lifte bei Gleichstand zuerst)
          const dpx = (f) => { let m = Infinity; const c = f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates.flat ? f.geometry.coordinates.flat() : [];
            for (let i = 1; i < c.length; i++) { const a = map.project(c[i - 1]), b2 = map.project(c[i]); const dx = b2.x - a.x, dy = b2.y - a.y, l2 = dx * dx + dy * dy;
              let t = l2 ? ((e.point.x - a.x) * dx + (e.point.y - a.y) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t)); m = Math.min(m, Math.hypot(a.x + t * dx - e.point.x, a.y + t * dy - e.point.y)); } return m; };
          const pick = sk.map((f) => [f, dpx(f) - (f.properties.k === 'l' ? 2 : 0)]).sort((x, y) => x[1] - y[1])[0][0];
          const o = skiById.get(pick.properties.k + pick.properties.i);
          if (o) { pick.properties.k === 'l' ? liftPopup(o, e.lngLat) : pistePopup(o, e.lngLat); return; }
        }
      }
      const tr = map.queryRenderedFeatures(bb, { layers: L(['trail-hit']) });
      if (tr.length) { trailPopup(tr, e.lngLat); return; }
      const base = map.queryRenderedFeatures(bb, { layers: L(['path', 'track']) })[0];
      if (base) {
        const nm = base.properties['name:de'] || base.properties.name;
        showPopup(e.lngLat, `<b>${base.layer.id === 'path' ? 'Wanderweg' : 'Forst-/Fahrweg'}</b><small>${nm ? esc(nm) + ' · ' : ''}Schwierigkeit unbekannt${osmBusy ? ' – Wegdaten laden noch' : ''}</small>`);
      }
    });
    for (const l of [...tapLayers, 'trail-hit']) { map.on('mouseenter', l, () => map.getCanvas().style.cursor = 'pointer'); map.on('mouseleave', l, () => map.getCanvas().style.cursor = ''); }
    map.on('contextmenu', (e) => heightPopup(e.lngLat));
    // langes Drücken auf dem Handy
    let lp = null, lpStart = null;
    const cv = map.getCanvasContainer();
    cv.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || selecting) { clearTimeout(lp); return; }
      const t = e.touches[0]; lpStart = [t.clientX, t.clientY];
      clearTimeout(lp);
      lp = setTimeout(() => {
        if (plan.on) return;
        const r = cv.getBoundingClientRect();
        heightPopup(map.unproject([lpStart[0] - r.left, lpStart[1] - r.top]));
        if (navigator.vibrate) navigator.vibrate(15);
      }, 550);
    }, { passive: true });
    cv.addEventListener('touchmove', (e) => {
      if (!lpStart) return;
      const t = e.touches[0];
      if (e.touches.length > 1 || Math.hypot(t.clientX - lpStart[0], t.clientY - lpStart[1]) > 10) clearTimeout(lp);
    }, { passive: true });
    cv.addEventListener('touchend', () => clearTimeout(lp), { passive: true });
    cv.addEventListener('touchcancel', () => clearTimeout(lp), { passive: true });
  }

  // ---------- Untere Leiste & Fenster ----------
  let openSheet = null;
  function setSheet(id) {
    if (selecting && id !== 'sOff') endSelect();
    for (const s of ['sOff', 'sTour', 'sLage', 'sMore', 'sSos', 'sSki', 'sTrain', 'sNews']) $(s).classList.toggle('hide', s !== id);
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.s === id));
    openSheet = id;
    document.body.classList.toggle('sheet-open', !!id);
    $('profile').classList.toggle('hide', !!id || !activeTour);
    document.body.classList.toggle('prof', !id && !!activeTour);
    if (id === 'sOff') { renderRegions(); storageInfo(); }
    if (id === 'sTour') renderTours();
    if (id === 'sSki') renderSkiList();
    if (id === 'sTrain') trainSearch(false);
    if (id === 'sMore') storageInfo();
    if (id === 'sLage') { loadWeather(false); loadAvalanche(false); }
    if (id !== 'sLage' && id) wxTarget = null;
    if (!id && popup) { /* Popup bleibt */ }
  }
  document.querySelectorAll('#tabs button').forEach((b) => b.onclick = () => {
    if (b.dataset.x === 'plan') { if (selecting || downloading) return; planOpen({}); return; }
    setSheet(openSheet === b.dataset.s && !selecting && !downloading ? null : b.dataset.s);
  });

  async function storageInfo() {
    let txt = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        txt = `Belegt: ${fmtMb(e.usage || 0)} · frei ca. ${fmtMb(Math.max(0, (e.quota || 0) - (e.usage || 0)))}`;
      }
      if (navigator.storage && navigator.storage.persisted && await navigator.storage.persisted()) txt += ' · dauerhaft gesichert';
    } catch (e) { /* */ }
    const n = regions().length;
    $('storeTxt').textContent = (n ? `${n} Gebiet${n > 1 ? 'e' : ''} gespeichert. ` : 'Noch keine Gebiete gespeichert. ') + txt;
    $('moreStore').textContent = txt || 'Keine Angabe möglich';
  }
  $('bClearSeen').onclick = async () => {
    try { await caches.delete(C_SEEN); seenCache = await caches.open(C_SEEN); seenCount = 0; ls.set('bk-seen-n', 0); toast('Zwischenspeicher geleert – deine Gebiete bleiben'); storageInfo(); } catch (e) { toast('Ging nicht'); }
  };

  // ---------- Offline-Gebiete ----------
  const regions = () => ls.get('bk-regions', []);
  const saveRegions = (r) => ls.set('bk-regions', r);
  function tileRange(b, z) {
    const n = 2 ** z, cl = (v) => Math.max(0, Math.min(n - 1, v));
    return { z, x0: cl(Math.floor(lon2fx(b[0], z))), x1: cl(Math.floor(lon2fx(b[2], z))), y0: cl(Math.floor(lat2fy(b[3], z))), y1: cl(Math.floor(lat2fy(b[1], z))) };
  }
  const rangeCount = (r) => (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
  const V_SIZE = (z) => z >= 14 ? 22e3 : z === 13 ? 30e3 : z === 12 ? 50e3 : z >= 9 ? 130e3 : 320e3;
  const D_SIZE = 140e3, D_LOW = 260e3;
  function countRegion(b) {
    let n = 0, bytes = 0;
    for (let z = 0; z <= VMAX; z++) { const c = rangeCount(tileRange(b, z)); n += c; bytes += c * V_SIZE(z); }
    for (let z = 0; z <= DMAX; z++) { const c = rangeCount(tileRange(b, z)); n += c; bytes += c * (z <= 9 ? D_LOW : D_SIZE); }
    const o = rangeCount(tileRange(b, OZ)); n += o; bytes += o * 750e3;
    return { n, bytes };
  }
  function* regionTiles(b) {
    for (let z = 0; z <= DMAX; z++) { const r = tileRange(b, z); for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield ['dem', z, x, y]; }
    for (let z = 0; z <= VMAX; z++) { const r = tileRange(b, z); for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield ['omt', z, x, y]; }
    { const r = tileRange(b, OZ); for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) yield ['osm', OZ, x, y]; }
  }
  function inRegion(b, z, x, y) { const r = tileRange(b, z); return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1; }

  function drawRegions() {
    if (!map || !map.getSource('regions')) return;
    setSrc('regions', { type: 'FeatureCollection', features: regions().map((r) => ({
      type: 'Feature', properties: { name: r.name },
      geometry: { type: 'Polygon', coordinates: [[[r.b[0], r.b[1]], [r.b[2], r.b[1]], [r.b[2], r.b[3]], [r.b[0], r.b[3]], [r.b[0], r.b[1]]]] },
    })) });
  }

  const ICON_EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>';
  const ICON_SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M7 8l5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

  function renderRegions() {
    const rs = regions(), el = $('regions');
    if (!rs.length) { el.innerHTML = '<div class="empty">Tipp: Wähl unten ein Gebiet aus oder speicher dein eigenes. Am besten im WLAN.</div>'; return; }
    el.innerHTML = rs.map((r) => `<div class="item"><div class="t"><b>${esc(r.name)}</b><span>${fmtMb(r.bytes)} · ${new Date(r.d).toLocaleDateString('de-DE')}${Date.now() - r.d > 30 * 864e5 ? ' · <b style="color:#ffcc4d">bitte aktualisieren</b>' : ''}${r.fail ? ' · ' + r.fail + ' fehlen' : ''}${r.osmFail ? ' · ohne Wegdetails' : !r.v2 ? ' · <b style="color:#ffcc4d">für Routen & Ski einmal aktualisieren</b>' : ''}</span></div>
      <button class="ic" data-upd="${r.id}" aria-label="Aktualisieren"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg></button>
      <button class="ic" data-chk="${r.id}" aria-label="Prüfen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 7"/></svg></button>
      <button class="ic" data-show="${r.id}" aria-label="Anzeigen">${ICON_EYE}</button><button class="ic" data-del="${r.id}" aria-label="Löschen">${ICON_DEL}</button></div>`).join('');
    el.querySelectorAll('[data-chk]').forEach((b) => b.onclick = () => checkRegion(b.dataset.chk));
    el.querySelectorAll('[data-show]').forEach((b) => b.onclick = () => {
      const r = regions().find((x) => x.id === b.dataset.show); if (!r) return;
      setSheet(null); map.fitBounds([[r.b[0], r.b[1]], [r.b[2], r.b[3]]], { padding: 40, duration: 900 });
    });
    el.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => askDelete(b.dataset.del, b));
    el.querySelectorAll('[data-upd]').forEach((b) => b.onclick = () => updateRegion(b.dataset.upd));
  }
  async function checkRegion(id) {
    const r = regions().find((x) => x.id === id); if (!r) return;
    await ready; if (!offCache) return;
    toast('Wird geprüft …', 8000);
    let miss = 0, osmMiss = 0, n = 0;
    const keys = await offCache.keys();
    const have = new Set(keys.map((k) => k.url));
    for (const [k, z, x, y] of regionTiles(r.b)) { n++; if (!have.has(keyOf(k, z, x, y))) { if (k === 'osm') osmMiss++; else miss++; } }
    const fontsOk = FONTS.every((f) => have.has(keyOf('font', f, '0-255', 0)));
    if (!miss && !osmMiss && fontsOk) toast(`„${r.name}“ ist komplett offline da ✓ (${fmtInt(n)} Teile)`, 4500);
    else toast(`${miss ? miss + ' Kartenteile fehlen. ' : ''}${osmMiss ? 'Wegdetails fehlen. ' : ''}${!fontsOk ? 'Schrift fehlt. ' : ''}Tipp auf Aktualisieren (Pfeil).`, 6000);
  }
  function remindOld() {
    const old = regions().filter((r) => Date.now() - r.d > 45 * 864e5);
    if (!old.length || ls.get('bk-remind', 0) > Date.now() - 864e5) return;
    ls.set('bk-remind', Date.now());
    setTimeout(() => toast(`„${old[0].name}“ ist über 6 Wochen alt – im WLAN mal aktualisieren`, 5000), 2500);
  }
  async function updateRegion(id) {
    const r = regions().find((x) => x.id === id); if (!r || downloading) return;
    if (!navigator.onLine) { toast('Zum Aktualisieren brauchst du Internet'); return; }
    await ready;
    $('offList').classList.add('hide'); $('offDl').classList.remove('hide');
    $('dlTitle').textContent = 'Wird aktualisiert …'; $('dlName').textContent = r.name;
    // Wegdetails neu holen, fehlende Kacheln ergänzen
    const rr = tileRange(r.b, OZ);
    for (let x = rr.x0; x <= rr.x1; x++) for (let y = rr.y0; y <= rr.y1; y++) { try { await offCache.delete(keyOf('osm', OZ, x, y)); if (seenCache) await seenCache.delete(keyOf('osm', OZ, x, y)); } catch (e) { /* */ } }
    downloading = true; dlAbort = new AbortController();
    const res = await downloadRegion(r.b, r.n, dlAbort.signal);
    downloading = false;
    $('offDl').classList.add('hide'); $('offList').classList.remove('hide');
    if (res.aborted) { toast('Abgebrochen'); return; }
    saveRegions(regions().map((x) => x.id === id ? { ...x, d: Date.now(), fail: res.fail, osmFail: res.osmFail, v2: !res.osmFail } : x));
    renderRegions(); storageInfo();
    toast(res.osmFail ? 'Karte ok – Wegdetails weiterhin nicht erreichbar' : `„${r.name}“ ist aktuell ✓`, 4000);
  }
  async function askDelete(id, btn) {
    if (btn.dataset.sure !== '1') { btn.dataset.sure = '1'; btn.style.color = '#ff6b6b'; toast('Nochmal tippen zum Löschen'); setTimeout(() => { btn.dataset.sure = ''; btn.style.color = ''; }, 3000); return; }
    const all = regions(), r = all.find((x) => x.id === id); if (!r) return;
    const others = all.filter((x) => x.id !== id);
    saveRegions(others); drawRegions(); renderRegions();
    toast('Gebiet wird gelöscht …');
    await ready;
    if (offCache) {
      for (const [k, z, x, y] of regionTiles(r.b)) {
        if (others.some((o) => inRegion(o.b, z, x, y))) continue;
        try { await offCache.delete(keyOf(k, z, x, y)); } catch (e) { /* */ }
      }
    }
    toast(`„${r.name}“ gelöscht`); storageInfo();
  }

  $('presets').innerHTML = PRESETS.map((p, i) => `<button class="chip" data-p="${i}">${esc(p.n)}</button>`).join('');
  $('presets').querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
    const p = PRESETS[+b.dataset.p];
    beginSelect(p.n);
    map.fitBounds([[p.b[0], p.b[1]], [p.b[2], p.b[3]]], { padding: framePad(), duration: 900 });
  });

  // Auswahl-Modus
  let selecting = false, downloading = false;
  function framePad() {
    const sh = $('sOff').getBoundingClientRect();
    const top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--st')) || 0) + 70;
    return { top: top + 4, bottom: innerHeight - sh.top + 20, left: 28, right: 28 };
  }
  function placeFrame() {
    // Rahmen unter den Knöpfen oben links beginnen lassen
    const tb = document.querySelector('#top .col').getBoundingClientRect().bottom;
    const sh = $('sOff').getBoundingClientRect();
    const f = $('frame');
    f.style.left = '20px'; f.style.right = '20px'; f.style.top = (tb + 14) + 'px'; f.style.height = Math.max(120, sh.top - tb - 30) + 'px';
  }
  function frameBounds() {
    const f = $('frame').getBoundingClientRect(), r = map.getContainer().getBoundingClientRect();
    const a = map.unproject([f.left - r.left, f.top - r.top]), b = map.unproject([f.right - r.left, f.bottom - r.top]);
    return [Math.min(a.lng, b.lng), Math.min(a.lat, b.lat), Math.max(a.lng, b.lng), Math.max(a.lat, b.lat)].map((v) => +v.toFixed(5));
  }
  function beginSelect(name) {
    if (!map) return;
    if (is3d) $('b3d').click();
    if (map.getBearing() || map.getPitch()) map.jumpTo({ bearing: 0, pitch: 0 });
    selecting = true; document.body.classList.add('sel');
    setSheet('sOff');
    $('offList').classList.add('hide'); $('offSel').classList.remove('hide'); $('offDl').classList.add('hide');
    $('regName').value = name || '';
    $('frame').classList.remove('hide');
    requestAnimationFrame(() => { placeFrame(); estimate(); });
  }
  function endSelect() {
    selecting = false; document.body.classList.remove('sel');
    $('frame').classList.add('hide');
    $('offList').classList.remove('hide'); $('offSel').classList.add('hide');
  }
  let estT = 0;
  function estimateSoon() { if (!estT) estT = requestAnimationFrame(() => { estT = 0; estimate(); }); }
  function estimate() {
    if (!selecting) return;
    const b = frameBounds(), c = countRegion(b), tooBig = c.n > MAX_TILES;
    $('estMb').textContent = fmtMb(c.bytes); $('estTiles').textContent = fmtInt(c.n);
    $('estWarn').classList.toggle('hide', !tooBig);
    $('bDl').disabled = tooBig;
  }
  $('bNew').onclick = () => beginSelect('');
  $('bSelCancel').onclick = () => endSelect();
  addEventListener('resize', () => { if (selecting) { placeFrame(); estimate(); } });

  // Download
  let dlAbort = null;
  $('bDl').onclick = async () => {
    if (!navigator.onLine) { toast('Du bist offline – zum Speichern brauchst du Internet'); return; }
    await ready;
    if (!offCache) { toast('Dein Browser erlaubt keinen Offline-Speicher'); return; }
    const b = frameBounds(), c = countRegion(b);
    const name = ($('regName').value || '').trim() || `Gebiet ${regions().length + 1}`;
    endSelect();
    $('offList').classList.add('hide'); $('offDl').classList.remove('hide');
    $('dlTitle').textContent = 'Wird gespeichert …'; $('dlName').textContent = name;
    downloading = true;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* */ }
    dlAbort = new AbortController();
    const res = await downloadRegion(b, c.n, dlAbort.signal);
    downloading = false;
    $('offDl').classList.add('hide'); $('offList').classList.remove('hide');
    if (res.aborted) { toast('Abgebrochen'); return; }
    const r = { id: Date.now().toString(36), name, b, n: c.n, bytes: res.bytes, d: Date.now(), fail: res.fail, v2: !res.osmFail };
    saveRegions([...regions(), r]); drawRegions(); renderRegions(); storageInfo();
    r.osmFail = res.osmFail || 0; saveRegions(regions().map((x) => x.id === r.id ? r : x));
    toast(res.fail ? `Gespeichert – ${res.fail} Kacheln fehlen, nochmal speichern füllt sie auf`
      : res.osmFail ? `Karte gespeichert ✓ – Wegdetails gerade nicht erreichbar, später „Aktualisieren“ tippen` : `„${name}“ ist jetzt offline verfügbar ✓`, 5000);
  };
  $('bDlCancel').onclick = () => dlAbort && dlAbort.abort();

  async function downloadRegion(b, total, signal) {
    const it = regionTiles(b);
    const fontJobs = []; for (const f of FONTS) for (const rg of FONT_RANGES) fontJobs.push(['font', f, rg, 0]);
    const jobs = (function* () { yield* fontJobs; yield* it; })();
    const all = total + fontJobs.length;
    let done = 0, bytes = 0, fail = 0, raf = 0;
    const paint = () => { raf = 0; $('dlBar').style.width = (done / all * 100).toFixed(1) + '%'; $('dlCount').textContent = `${fmtInt(done)} / ${fmtInt(all)}`; $('dlMb').textContent = fmtMb(bytes); };
    const tick = () => { if (!raf) raf = requestAnimationFrame(paint); };
    let osmFail = 0;
    async function one(job) {
      const [kind, a, bb, cc] = job, key = keyOf(kind, a, bb, cc);
      if (kind === 'osm') {
        const hitO = await offCache.match(key);
        if (hitO) { try { const jo = await hitO.clone().json(); if (jo && jo.v === OSM_V && jo.net !== undefined) return; } catch (e) { /* neu laden */ } }
        const s2 = seenCache && await seenCache.match(key);
        if (s2) {
          const buf = await s2.arrayBuffer();
          let okV = false; try { const jj = JSON.parse(new TextDecoder().decode(buf)); okV = jj.v === OSM_V && jj.net !== undefined; } catch (e) { /* */ }
          if (okV) { await offCache.put(key, new Response(buf, { headers: { 'content-type': 'application/json' } })); bytes += buf.byteLength; return; }
        }
        $('dlTitle').textContent = 'Wegdetails werden geladen …';
        const j = await getOsmTile(bb, cc, { target: 'off', force: true, signal, net: true });
        if (j) { bytes += JSON.stringify(j).length; osmTiles.set(bb + '/' + cc, j); rebuildTrails(); } else if (!signal.aborted) osmFail++;
        return;
      }
      let hit = await offCache.match(key);
      if (!hit && seenCache) { const s = await seenCache.match(key); if (s) { const buf = await s.arrayBuffer(); await offCache.put(key, new Response(buf)); bytes += buf.byteLength; return; } }
      if (hit) { const len = +(hit.headers.get('x-len') || 0); bytes += len || (kind === 'dem' ? D_SIZE : 20e3); return; }
      for (let tries = 0; tries < 3; tries++) {
        if (signal.aborted) return;
        try {
          const r = await netFetch(remoteUrl(kind, a, bb, cc), signal, 20000);
          if (r.status === 404 || r.status === 204) { await offCache.put(key, new Response(new ArrayBuffer(0), { headers: { 'x-len': '0' } })); return; }
          if (!r.ok) throw new Error(r.status);
          const buf = await r.arrayBuffer();
          await offCache.put(key, new Response(buf, { headers: { 'x-len': String(buf.byteLength) } }));
          bytes += buf.byteLength; return;
        } catch (e) {
          if (signal.aborted) return;
          await new Promise((res) => setTimeout(res, 600 * (tries + 1)));
        }
      }
      fail++;
    }
    async function worker() {
      for (;;) {
        if (signal.aborted) return;
        const n = jobs.next(); if (n.done) return;
        await one(n.value); done++; tick();
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
    paint();
    return { aborted: signal.aborted, bytes, fail, osmFail };
  }

  // ---------- Touren (GPX) ----------
  const tours = () => ls.get('bk-tours', []);
  let activeTour = null, prof = null;
  function dist(a, b) {
    const R = 6371000, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }
  const fmtDist = (m) => m < 1000 ? fmtInt(m) + ' m' : (m / 1000).toLocaleString('de-DE', { maximumFractionDigits: m < 10000 ? 1 : 0 }) + ' km';

  function parseGpx(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Keine gültige GPX-Datei');
    const tag = (el, n) => el.getElementsByTagNameNS('*', n);
    const num = (el, n) => { const e = tag(el, n)[0]; const v = e ? parseFloat(e.textContent) : NaN; return isFinite(v) ? v : null; };
    let nodes = [...tag(doc, 'trkpt')]; if (!nodes.length) nodes = [...tag(doc, 'rtept')];
    const pts = nodes.map((n) => [+parseFloat(n.getAttribute('lon')).toFixed(6), +parseFloat(n.getAttribute('lat')).toFixed(6), num(n, 'ele')])
      .filter((p) => isFinite(p[0]) && isFinite(p[1]));
    const wpts = [...tag(doc, 'wpt')].map((n) => { const nm = tag(n, 'name')[0]; return [+n.getAttribute('lon'), +n.getAttribute('lat'), nm ? nm.textContent.trim().slice(0, 40) : '']; })
      .filter((p) => isFinite(p[0]) && isFinite(p[1]));
    let name = '';
    const trk = tag(doc, 'trk')[0] || tag(doc, 'rte')[0];
    if (trk) { const n = [...trk.children].find((c) => c.localName === 'name'); if (n) name = n.textContent.trim(); }
    if (!name) { const md = tag(doc, 'metadata')[0]; if (md) { const n = tag(md, 'name')[0]; if (n) name = n.textContent.trim(); } }
    return { pts, wpts, name };
  }
  function thin(pts, max) {
    if (pts.length <= max) return pts;
    const step = pts.length / max, out = [];
    for (let i = 0; i < max; i++) out.push(pts[Math.floor(i * step)]);
    out.push(pts[pts.length - 1]); return out;
  }
  function computeStats(pts) {
    const cum = [0]; let d = 0, up = 0, down = 0, ref = null, max = -Infinity, min = Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (i) { d += dist(pts[i - 1], pts[i]); cum.push(d); }
      const e = pts[i][2];
      if (e != null) {
        max = Math.max(max, e); min = Math.min(min, e);
        if (ref == null) ref = e;
        else if (e - ref >= 5) { up += e - ref; ref = e; }
        else if (ref - e >= 5) { down += ref - e; ref = e; }
      }
    }
    return { cum, d, up, down, max: isFinite(max) ? max : null, min: isFinite(min) ? min : null };
  }

  $('gpxIn').onchange = async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const g = parseGpx(await f.text());
      if (g.pts.length < 2) throw new Error('In der Datei ist keine Strecke');
      let pts = thin(g.pts, 4000);
      const missing = pts.filter((p) => p[2] == null).length;
      if (missing > pts.length * 0.2) {
        toast('Höhen werden aus der Karte ergänzt …', 4000);
        for (const p of pts) if (p[2] == null) { const h = await elevAt(p[0], p[1]); p[2] = h != null ? Math.round(h) : null; }
      }
      pts = pts.map((p) => [p[0], p[1], p[2] != null ? Math.round(p[2] * 10) / 10 : null]);
      const s = computeStats(pts);
      const t = { id: Date.now().toString(36), name: g.name || f.name.replace(/\.gpx$/i, ''), pts, wpts: g.wpts.slice(0, 200), d: s.d, up: s.up, down: s.down, max: s.max };
      const all = [t, ...tours()];
      if (!ls.set('bk-tours', all)) { ls.set('bk-tours', all.slice(0, Math.max(1, all.length - 3))); toast('Speicher für Touren fast voll – älteste entfernt'); }
      showTour(t, true);
    } catch (err) { toast(err.message || 'Datei konnte nicht gelesen werden', 4000); }
  };

  function renderTours() {
    const ts = tours(), el = $('tours');
    $('spurBox').classList.toggle('hide', !lastSpur);
    if (lastSpur) $('spurTxt').textContent = `Letzte Spur vom ${new Date(lastSpur.start).toLocaleDateString('de-DE')} · ${lastSpur.cp.length} Punkte`;
    if (!ts.length) { el.innerHTML = '<div class="empty">Noch keine Touren. Exportier eine Tour als GPX (z. B. aus Komoot oder Garmin Connect) und öffne sie hier.</div>'; return; }
    el.innerHTML = ts.map((t) => `<div class="item"><div class="t"><b>${t.kind === 'ski' ? '⛷ ' : t.plan ? '' : ''}${esc(t.name)}</b><span>${fmtDist(t.d)} · ↑ ${fmtInt(t.up)} m · ↓ ${fmtInt(t.down)} m · ca. ${fmtDur(t.kind === 'ski' && t.time ? t.time : walkTime(t.d, t.up, t.down))}${t.plan ? ' · selbst geplant' : ''}</span></div>
      ${t.plan ? `<button class="ic" data-edit="${t.id}" aria-label="Bearbeiten">${ICON_EDIT}</button>` : ''}<button class="ic" data-gpx="${t.id}" aria-label="Als GPX teilen">${ICON_SHARE}</button>
      <button class="ic" data-show="${t.id}" aria-label="Anzeigen">${ICON_EYE}</button><button class="ic" data-del="${t.id}" aria-label="Löschen">${ICON_DEL}</button></div>`).join('');
    el.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => { const t = tours().find((x) => x.id === b.dataset.edit); if (t) editTour(t); });
    el.querySelectorAll('[data-gpx]').forEach((b) => b.onclick = () => { const t = tours().find((x) => x.id === b.dataset.gpx); if (t) shareTour(t); });
    el.querySelectorAll('[data-show]').forEach((b) => b.onclick = () => { const t = tours().find((x) => x.id === b.dataset.show); if (t) showTour(t, true); });
    el.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.style.color = '#ff6b6b'; toast('Nochmal tippen zum Löschen'); setTimeout(() => { b.dataset.sure = ''; b.style.color = ''; }, 3000); return; }
      ls.set('bk-tours', tours().filter((x) => x.id !== b.dataset.del));
      if (activeTour && activeTour.id === b.dataset.del) hideTour();
      renderTours();
    });
  }

  function tourGpx(t) {
    const x = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const pts = t.pts.map((p) => `<trkpt lat="${p[1]}" lon="${p[0]}">${p[2] != null ? `<ele>${p[2]}</ele>` : ''}</trkpt>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Bergkarte" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${x(t.name)}</name></metadata><trk><name>${x(t.name)}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>`;
  }
  async function shareTour(t) {
    const name = (t.name.replace(/[^\wäöüÄÖÜß -]+/g, '').trim().replace(/\s+/g, '-') || 'Tour') + '.gpx';
    const file = new File([tourGpx(t)], name, { type: 'application/gpx+xml' });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: t.name }); return; } } catch (e) { return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function editTour(t) { if (!t.plan) return; showTour(t, false); planOpen({ wps: t.plan.wps.map((w) => ({ ...w })), prof: t.plan.prof, maxD: t.plan.maxD, editId: t.id }); }
  function showTour(t, fit) {
    if (!map || !map.getSource('track')) return;
    activeTour = t; ls.set('bk-active-tour', t.id);
    const segF = (t.seg || []).filter((x) => x[1] > x[0] && x[2]).map((x) => ({ type: 'Feature', properties: { col: x[2] }, geometry: { type: 'LineString', coordinates: t.pts.slice(x[0], x[1] + 1).map((p) => [p[0], p[1]]) } }));
    setSrc('track', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: t.pts.map((p) => [p[0], p[1]]) } }, ...segF] });
    const f = [
      { type: 'Feature', properties: { t: 'start' }, geometry: { type: 'Point', coordinates: t.pts[0].slice(0, 2) } },
      { type: 'Feature', properties: { t: 'end' }, geometry: { type: 'Point', coordinates: t.pts[t.pts.length - 1].slice(0, 2) } },
      ...(t.wpts || []).map((w) => ({ type: 'Feature', properties: { t: 'wpt', name: w[2] }, geometry: { type: 'Point', coordinates: [w[0], w[1]] } })),
    ];
    setSrc('trackpts', { type: 'FeatureCollection', features: f });
    $('pName').textContent = t.name;
    $('pDist').textContent = fmtDist(t.d); $('pUp').textContent = fmtInt(t.up) + ' m'; $('pDown').textContent = fmtInt(t.down) + ' m';
    $('pMax').textContent = t.max != null ? fmtInt(t.max) + ' m' : '–';
    $('pTime').textContent = fmtDur(t.kind === 'ski' && t.time ? t.time : walkTime(t.d, t.up, t.down));
    $('pTimeL').textContent = t.kind === 'ski' ? 'Zeit ca.' : 'Gehzeit';
    $('pGrade').textContent = t.grade || '–'; if (!t.grade) setTimeout(updateTourGrade, 300);
    $('bProfEdit').classList.toggle('hide', !t.plan);
    navUi();
    prof = computeStats(t.pts);
    if (fit) {
      setSheet(null);
      let w = 180, s = 90, e = -180, n = -90;
      for (const p of t.pts) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); n = Math.max(n, p[1]); }
      map.fitBounds([[w, s], [e, n]], { padding: { top: 90, bottom: 280, left: 40, right: 80 }, duration: 1000, maxZoom: 15 });
    } else {
      $('profile').classList.toggle('hide', !!openSheet); document.body.classList.toggle('prof', !openSheet);
    }
    requestAnimationFrame(() => drawProfile(-1));
  }
  function hideTour() {
    activeTour = null; prof = null; ls.set('bk-active-tour', null);
    if (map && map.getSource('track')) { setSrc('track', EMPTY); setSrc('trackpts', EMPTY); setSrc('cursor', EMPTY); }
    $('profile').classList.add('hide'); document.body.classList.remove('prof');
  }
  $('bProfClose').onclick = () => {
    const b = $('bProfClose');
    if (nav) {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; toast('Nochmal tippen beendet die Tour'); setTimeout(() => b.dataset.sure = '', 3000); return; }
      b.dataset.sure = ''; navStop();
    }
    hideTour();
  };

  function drawProfile(hi) {
    const cv = $('pCv');
    if (!activeTour || !prof || $('profile').classList.contains('hide')) return;
    const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const pts = activeTour.pts, cum = prof.cum, total = prof.d || 1;
    const es = pts.map((p) => p[2]).filter((v) => v != null);
    if (!es.length) { g.fillStyle = '#93a1a8'; g.font = '13px system-ui'; g.fillText('Keine Höhendaten in dieser Tour', 8, H / 2); return; }
    let lo = Math.min(...es), hi2 = Math.max(...es); const pad = Math.max(20, (hi2 - lo) * 0.08); lo -= pad; hi2 += pad;
    const L = 40, Rr = 6, T = 6, Bm = 18, pw = W - L - Rr, ph = H - T - Bm;
    const X = (d) => L + d / total * pw, Y = (e) => T + (1 - (e - lo) / (hi2 - lo)) * ph;
    // Gitter
    g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 1; g.fillStyle = '#93a1a8'; g.font = '10px system-ui'; g.textAlign = 'right'; g.textBaseline = 'middle';
    const stepE = [50, 100, 200, 250, 500, 1000].find((s) => (hi2 - lo) / s <= 4) || 1000;
    for (let e = Math.ceil(lo / stepE) * stepE; e <= hi2; e += stepE) { const y = Y(e); g.beginPath(); g.moveTo(L, y); g.lineTo(W - Rr, y); g.stroke(); g.fillText(fmtInt(e), L - 5, y); }
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    const stepD = [500, 1000, 2000, 5000, 10000, 20000, 50000].find((s) => total / s <= 6) || 100000;
    for (let d = stepD; d < total; d += stepD) g.fillText(fmtDist(d), X(d), H - 3);
    // Fläche
    const grd = g.createLinearGradient(0, T, 0, T + ph); grd.addColorStop(0, 'rgba(255,90,31,.55)'); grd.addColorStop(1, 'rgba(255,90,31,.04)');
    g.beginPath(); let started = false, lastX = L;
    for (let i = 0; i < pts.length; i++) { if (pts[i][2] == null) continue; const x = X(cum[i]), y = Y(pts[i][2]); if (!started) { g.moveTo(x, T + ph); g.lineTo(x, y); started = true; } else g.lineTo(x, y); lastX = x; }
    g.lineTo(lastX, T + ph); g.closePath(); g.fillStyle = grd; g.fill();
    g.beginPath(); started = false;
    for (let i = 0; i < pts.length; i++) { if (pts[i][2] == null) continue; const x = X(cum[i]), y = Y(pts[i][2]); started ? g.lineTo(x, y) : (g.moveTo(x, y), started = true); }
    g.strokeStyle = ACC; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
    if (nav && navAlong != null) {
      const x = X(Math.min(total, navAlong));
      g.setLineDash([3, 3]); g.strokeStyle = '#4aa3ff'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke(); g.setLineDash([]);
      let k = 0; while (k < cum.length - 1 && cum[k + 1] < navAlong) k++;
      if (pts[k][2] != null) { g.fillStyle = '#2f86d6'; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(x, Y(pts[k][2]), 5.5, 0, 7); g.fill(); g.stroke(); }
    }
    if (hi >= 0 && pts[hi][2] != null) {
      const x = X(cum[hi]), y = Y(pts[hi][2]);
      g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill();
      const label = `${fmtDist(cum[hi])} · ${fmtInt(pts[hi][2])} m`;
      g.font = '600 12px system-ui'; const tw = g.measureText(label).width + 12;
      const bx = Math.min(Math.max(x - tw / 2, L), W - Rr - tw);
      g.fillStyle = 'rgba(0,0,0,.75)'; g.beginPath(); g.roundRect ? g.roundRect(bx, T, tw, 20, 6) : g.rect(bx, T, tw, 20); g.fill();
      g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(label, bx + 6, T + 10);
    }
  }
  (function profileScrub() {
    const cv = $('pCv');
    const at = (e) => {
      if (!activeTour || !prof) return;
      const r = cv.getBoundingClientRect(), L = 40, pw = r.width - L - 6;
      const d = Math.max(0, Math.min(1, (e.clientX - r.left - L) / pw)) * prof.d;
      let lo = 0, hi = prof.cum.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (prof.cum[m] < d) lo = m + 1; else hi = m; }
      drawProfile(lo);
      const p = activeTour.pts[lo];
      setSrc('cursor', { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p[0], p[1]] } });
    };
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); at(e); });
    cv.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'touch') at(e); });
    const end = () => { drawProfile(-1); if (map && map.getSource('cursor')) setSrc('cursor', EMPTY); };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    addEventListener('resize', () => drawProfile(-1));
  })();

  // ---------- Wegdetails aus OpenStreetMap ----------
  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
  const SAC = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };
  const VIS = { excellent: 0, good: 0, intermediate: 1, bad: 2, horrible: 3, no: 4 };
  const T_INFO = [
    null,
    ['T1', 'Wandern', 'blau', 'Gut angelegter Weg, kaum Absturzgefahr. Turnschuhe reichen meist.'],
    ['T2', 'Bergwandern', 'rot', 'Durchgehende Spur, teils steil. Trittsicherheit und feste Schuhe nötig.'],
    ['T3', 'Anspruchsvolles Bergwandern', 'schwarz', 'Ausgesetzte Stellen, evtl. mit Seilen/Ketten. Hände manchmal nötig, schwindelfrei sein.'],
    ['T4', 'Alpinwandern', 'alpin', 'Spur nicht immer da, Hände oft nötig, ausgesetzt. Evtl. Schneefelder. Erfahrung nötig.'],
    ['T5', 'Anspruchsvolles Alpinwandern', 'alpin', 'Oft weglos, einfache Kletterstellen (II). Evtl. Gletscher – Hochtourenausrüstung.'],
    ['T6', 'Schwieriges Alpinwandern', 'alpin', 'Weglos, Kletterstellen bis II–III, sehr ausgesetzt. Nur für sehr Erfahrene.'],
  ];
  const VIS_TXT = ['', 'Weg teils schwer zu erkennen', 'Weg schlecht sichtbar – Orientierung nötig', 'Kaum Wegspur – gute Orientierung nötig', 'Keine Wegspur – nur mit Karte/GPS'];
  const tileBbox = (x, y, z) => {
    const n = 2 ** z, lon = (v) => v / n * 360 - 180, lat = (v) => 180 / Math.PI * Math.atan(Math.sinh(Math.PI - 2 * Math.PI * v / n));
    return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
  };
  // Version 2: dazu das ganze Fußwegenetz (für den Routenplaner) und Pisten/Lifte (Ski-Modus)
  const OSM_V = 2;
  const NET_H = ['', 'footway', 'track', 'steps', 'bridleway', 'cycleway', 'pedestrian', 'living_street', 'residential', 'unclassified', 'service', 'road', 'tertiary', 'secondary', 'primary'];
  function overpassQuery(b) {
    const bb = [b[1], b[0], b[3], b[2]].map((v) => v.toFixed(5)).join(',');
    return `[out:json][timeout:90][bbox:${bb}];(way["highway"~"^(path|via_ferrata)$"];way["highway"]["sac_scale"];way["highway"]["via_ferrata_scale"];)->.w;.w out tags geom qt;rel(bw.w)["route"~"^(hiking|foot)$"];out body qt;`
      + `way["piste:type"]->.p;.p out tags geom qt;rel(bw.p)["route"="piste"];out body qt;`
      + `(way["aerialway"]["aerialway"!~"^(station|pylon|goods|explosive|zip_line|canopy)$"];way["railway"="funicular"];);out tags geom qt;`
      + `(way["landuse"="winter_sports"];rel["landuse"="winter_sports"];);out tags center qt;`
      + `(nwr["tourism"~"^(alpine_hut|wilderness_hut)$"];nwr["amenity"~"^(shelter|drinking_water)$"];node["natural"~"^(spring|peak)$"];node["emergency"~"^(phone|access_point)$"];node["aerialway"="station"];${CLB_Q('')});out center qt;`;
  }
  // Kletterhallen, Klettergärten, Bouldern, Eisfälle, Drytooling, Klettersteige
  const CLB_Q = (a) => `nwr["sport"~"climbing"]["sport"!~"climbing_adventure"]["climbing"!~"^(route_bottom|route_top|route|abseil|abseil_route)$"]${a};nwr["climbing"~"^(crag|area|boulder)$"]${a};nwr["climbing:ice"="yes"]${a};nwr["sport"="ice_climbing"]${a};rel["route"="via_ferrata"]${a};`;
  function clbCat(t) {
    if (t.route === 'via_ferrata') return 'ferrata';
    if (t['climbing:ice'] === 'yes' || /ice_climbing/.test(t.sport || '')) return 'ice';
    if (t['climbing:dry'] === 'yes' || t['climbing:mixed'] === 'yes') return 'dry';
    const sp = t.sport || '';
    if (!/climbing/.test(sp) && !t.climbing) return null;
    if (/climbing_adventure/.test(sp) && !/(^|;)climbing(;|$)/.test(sp)) return null;
    if (t.indoor === 'yes' || /sports_centre|sports_hall|fitness_centre/.test(t.leisure || '') || t.building) return 'gym';
    if (t.climbing === 'boulder' || t['climbing:boulder'] === 'yes' || /bouldering/.test(sp)) return 'boulder';
    if (t.leisure === 'pitch' || t.leisure === 'track') return 'wall';
    if (/route|abseil/.test(t.climbing || '')) return null;
    return 'crag';
  }
  function clbPick(t) {
    const g = (k) => t['climbing:grade:' + k];
    let gr = '';
    if (g('uiaa:min') || g('uiaa:max')) gr = 'UIAA ' + [g('uiaa:min'), g('uiaa:max')].filter(Boolean).join('–');
    else if (g('french:min') || g('french:max')) gr = [g('french:min'), g('french:max')].filter(Boolean).join('–') + ' (frz.)';
    else if (g('uiaa')) gr = 'UIAA ' + g('uiaa'); else if (g('french')) gr = g('french') + ' (frz.)';
    for (const k of ['ice', 'wi', 'dry', 'mixed']) if (g(k)) gr = (gr ? gr + ', ' : '') + (k === 'wi' ? 'WI ' : k === 'ice' ? 'Eis ' : k === 'dry' ? 'D ' : 'M ') + g(k);
    const o = { ct: clbCat(t), g: gr, rt: t['climbing:routes'], rk: t['climbing:rock'], len: t['climbing:length:max'] || t['climbing:length'], ori: t['climbing:orientation'],
      sc: t.via_ferrata_scale, bolt: t['climbing:sport'] === 'yes' || t['climbing:bolted'] === 'yes' ? 1 : 0, tr: t['climbing:toprope'] === 'yes' ? 1 : 0, fee: t.fee };
    for (const k of Object.keys(o)) if (o[k] == null || o[k] === '' || o[k] === 0) delete o[k];
    return o;
  }
  function netQuery(b) {
    const bb = [b[1], b[0], b[3], b[2]].map((v) => v.toFixed(5)).join(',');
    return `[out:json][timeout:120][bbox:${bb}];(way["highway"~"^(path|via_ferrata)$"];way["highway"]["sac_scale"];way["highway"]["via_ferrata_scale"];)->.w;`
      + `(way["highway"~"^(${NET_H.slice(1).join('|')})$"]["footway"!~"^(sidewalk|crossing|traffic_island|access_aisle)$"]["service"!~"^(parking_aisle|driveway|drive-through|emergency_access)$"]["indoor"!="yes"]; - .w;);out tags geom qt;`;
  }
  // Mehrere Server: antwortet einer nicht schnell, wird parallel der nächste gefragt – die erste gute Antwort zählt
  function overpassFetch(q, signal, maxMs = 90000) {
    const body = 'data=' + encodeURIComponent(q);
    return new Promise((resolve) => {
      const ctrls = []; let pending = 0, done = false, idx = 0, timer = null;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); ctrls.forEach((c) => c.abort()); resolve(v); };
      if (signal) signal.addEventListener('abort', () => finish(null));
      const next = () => {
        clearTimeout(timer);
        if (done) return;
        if (idx >= OVERPASS.length || (signal && signal.aborted)) { if (!pending) finish(null); return; }
        const ep = OVERPASS[idx++], ac = new AbortController(); ctrls.push(ac); pending++;
        netFetch(ep, ac.signal, maxMs, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
          .then(async (r) => {
            if (!r.ok) throw new Error(r.status);
            const j = await r.json();
            if (!j || !Array.isArray(j.elements) || (j.remark && /error|timed out|out of memory/i.test(j.remark))) throw new Error('leer');
            finish(j);
          })
          .catch(() => { pending--; if (!done) next(); });
        timer = setTimeout(next, 12000);
      };
      next();
    });
  }
  const PISTE_T = { downhill: 'd', nordic: 'n', skitour: 's', sled: 'r', hike: 'h', connection: 'c', snow_park: 'p', sleigh: 'r', ski_jump: 'x', ski_jump_landing: 'x', playground: 'p' };
  const PISTE_D = { novice: 1, easy: 2, intermediate: 3, advanced: 4, expert: 5, freeride: 6, extreme: 7 };
  function compactOsm(j, withNet) {
    const els = (j && j.elements) || [];
    const wayRoutes = new Map(), pisteRel = new Map();
    for (const r of els) {
      if (r.type !== 'relation') continue;
      const t = r.tags || {};
      if (t.route === 'piste') {
        const info = { n: t['piste:name'] || t.name || '', r: t['piste:ref'] || t.ref || '', df: PISTE_D[t['piste:difficulty']] || 0 };
        for (const m of r.members || []) if (m.type === 'way' && !pisteRel.has(m.ref)) pisteRel.set(m.ref, info);
        continue;
      }
      const label = [t.ref, t.name].filter(Boolean).join(' · ');
      if (!label) continue;
      for (const m of r.members || []) if (m.type === 'way') {
        const a = wayRoutes.get(m.ref) || [];
        if (a.length < 4 && !a.includes(label)) a.push(label);
        wayRoutes.set(m.ref, a);
      }
    }
    const ways = [], pois = [], net = [], pistes = [], lifts = [], areas = [];
    const seenW = new Set(), seenN = new Set(), seenP = new Set(), seenL = new Set();
    const geo = (e) => { const out = []; for (const p of e.geometry) if (p && isFinite(p.lat)) out.push([+p.lon.toFixed(5), +p.lat.toFixed(5)]); return out; };
    const noFoot = (t) => /^(no|private|use_sidepath)$/.test(t.foot || '') || (/^(no|private)$/.test(t.access || '') && !/^(yes|designated|permissive)$/.test(t.foot || ''));
    for (const e of els) {
      const t = e.tags || {};
      if (e.type === 'way' && Array.isArray(e.geometry)) {
        if ((t.highway === 'path' || t.highway === 'via_ferrata' || (t.highway && (t.sac_scale || t.via_ferrata_scale))) && !seenW.has(e.id)) {
          seenW.add(e.id);
          let seg = [];
          const push = () => { if (seg.length > 1) ways.push({ i: e.id, c: seg, s: SAC[t.sac_scale] || 0, v: VIS[t.trail_visibility] != null ? VIS[t.trail_visibility] : -1,
            f: t.via_ferrata_scale || (t.highway === 'via_ferrata' ? '?' : ''), n: t.name || '', r: t.ref || '', ro: (wayRoutes.get(e.id) || []).join(' | '),
            sf: t.surface || '', inc: t.incline || '', ...(noFoot(t) ? { nf: 1 } : {}) }); seg = []; };
          for (const p of e.geometry) { if (p && isFinite(p.lat)) seg.push([+p.lon.toFixed(5), +p.lat.toFixed(5)]); else push(); }
          push();
        } else if (NET_H.indexOf(t.highway) > 0 && !seenN.has(e.id) && !noFoot(t) && t.area !== 'yes') {
          seenN.add(e.id);
          const c = geo(e); if (c.length > 1) net.push({ i: e.id, h: NET_H.indexOf(t.highway), c, ...(t.name ? { n: String(t.name).slice(0, 60) } : {}) });
        }
        if (t['piste:type'] && !seenP.has(e.id)) {
          seenP.add(e.id);
          const rel = pisteRel.get(e.id) || {}, c = geo(e);
          if (c.length > 1) pistes.push({ i: e.id, c, t: PISTE_T[t['piste:type']] || 'o', df: PISTE_D[t['piste:difficulty']] || rel.df || 0,
            n: String(t['piste:name'] || t.name || rel.n || '').slice(0, 60), r: String(t['piste:ref'] || t.ref || rel.r || '').slice(0, 12), g: t['piste:grooming'] || '',
            ...(t.area === 'yes' ? { ar: 1 } : {}), ...(t['piste:lit'] === 'yes' || (t.lit === 'yes' && t['piste:type']) ? { lit: 1 } : {}) });
        }
        if ((t.aerialway || t.railway === 'funicular') && !seenL.has(e.id)) {
          seenL.add(e.id);
          const c = geo(e);
          const pick = { n: t.name, cap: t['aerialway:capacity'], occ: t['aerialway:occupancy'], dur: t['aerialway:duration'], heat: t['aerialway:heating'],
            bub: t['aerialway:bubble'], oh: t.opening_hours, ref: t.ref };
          const o = { i: e.id, c, t: t.aerialway || 'funicular' };
          for (const [a, v] of Object.entries(pick)) if (v) o[a] = String(v).slice(0, 80);
          if (c.length > 1) lifts.push(o);
        }
        if (t.landuse === 'winter_sports' && t.name && e.center) areas.push({ n: String(t.name).slice(0, 60), x: +e.center.lon.toFixed(5), y: +e.center.lat.toFixed(5), ...(t.website ? { web: t.website } : {}) });
      } else if (e.type !== 'relation' || e.center) {
        if (t.landuse === 'winter_sports') { if (t.name && e.center) areas.push({ n: String(t.name).slice(0, 60), x: +e.center.lon.toFixed(5), y: +e.center.lat.toFixed(5), ...(t.website ? { web: t.website } : {}) }); continue; }
        const lon = e.lon != null ? e.lon : e.center && e.center.lon, lat = e.lat != null ? e.lat : e.center && e.center.lat;
        if (lon == null) continue;
        const k = t.tourism === 'alpine_hut' ? 'hut' : t.tourism === 'wilderness_hut' ? 'whut' : t.amenity === 'shelter' ? 'shelter' : t.amenity === 'drinking_water' ? 'water'
          : t.natural === 'spring' ? 'spring' : t.natural === 'peak' ? 'peak' : t.emergency ? 'sos' : t.aerialway === 'station' ? 'stn' : clbCat(t) ? 'clb' : null;
        if (!k || (k === 'peak' && !t.name && !t['summit:cross']) || (k === 'stn' && !t.name)) continue;
        const o = { k, x: +lon.toFixed(5), y: +lat.toFixed(5) };
        const pick = { name: t.name, ele: t.ele, phone: t.phone || t['contact:phone'], web: t.website || t['contact:website'] || t.url, oh: t.opening_hours,
          beds: t.beds || t.capacity, wr: t.winter_room, wrc: t['winter_room:capacity'] || t['capacity:winter_room'], op: t.operator, cross: t['summit:cross'],
          ref: t.ref, pot: t.drinking_water, seas: t.seasonal, st: t.shelter_type, desc: t.description };
        for (const [a, v] of Object.entries(pick)) if (v) o[a] = String(v).slice(0, 160);
        if (k === 'clb') Object.assign(o, clbPick(t));
        pois.push(o);
      }
    }
    const out = { v: OSM_V, d: Date.now(), ways, pois, ski: { p: pistes, l: lifts, a: areas } };
    if (withNet) out.net = net;
    return out;
  }

  const osmTiles = new Map(), osmFailed = new Map();
  let osmLastFail = 0, osmRetryT = 0;
  let osmBusy = 0;
  async function getOsmTile(x, y, opts = {}) {
    const key = keyOf('osm', OZ, x, y);
    await ready;
    let old = null, base = null;
    if (!opts.force) {
      const hit = await cached(key);
      if (hit) {
        try {
          const j = await hit.json();
          if (j && j.ways) {
            if (opts.cacheOnly || navigator.onLine === false) return j;
            if (j.v === OSM_V) { if (!opts.net || j.net !== undefined) return j; base = j; } else old = j;
          }
        } catch (e) { /* kaputt → neu laden */ }
      }
    }
    if (opts.cacheOnly || navigator.onLine === false) return null;
    if (!opts.target) { try { if (offCache && await offCache.match(key)) opts = { ...opts, target: 'off' }; } catch (e) { /* */ } }
    const bb = tileBbox(x, y, OZ);
    await ovAcquire();
    try {
      if (!base) {
        const r = await overpassFetch(overpassQuery(bb), opts.signal);
        if (!r) return old;
        base = compactOsm(r, false);
      }
      if (opts.net && base.net === undefined) {
        const n = await overpassFetch(netQuery(bb), opts.signal, 120000);
        if (n) base.net = compactOsm(n, true).net;
      }
    } finally { ovRelease(); }
    const cache = opts.target === 'off' ? offCache : seenCache;
    if (cache) { try { await cache.put(key, new Response(JSON.stringify(base), { headers: { 'content-type': 'application/json' } })); } catch (e) { /* voll */ } }
    return base;
  }
  // Der Wegdaten-Server erlaubt nur wenige Anfragen gleichzeitig
  let ovSlots = 0; const ovWait = [];
  async function ovAcquire() { if (ovSlots < 2) { ovSlots++; return; } await new Promise((r) => ovWait.push(r)); ovSlots++; }
  function ovRelease() { ovSlots--; const n = ovWait.shift(); if (n) n(); }
  function osmStatus() {
    const on = navigator.onLine !== false;
    const sl = document.querySelector('#skiLeg b');
    if (sl) sl.textContent = osmBusy ? 'Pisten laden …' : Date.now() - osmLastFail < 30000 ? 'Server langsam – neuer Versuch gleich' : 'Pisten & Lifte';
    $('netTxt').textContent = (on ? 'Online' : 'Offline') + (osmBusy ? ' · Wegdaten …' : '');
  }
  async function loadOsmForView() {
    if (!map || map.getZoom() < 11.5) return;
    const b = map.getBounds(), z = OZ;
    const r = tileRange([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], z);
    const want = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) want.push([x, y]);
    if (want.length > 6) return;
    for (const [x, y] of want) {
      const k = x + '/' + y;
      if (osmTiles.has(k)) continue;
      const fail = osmFailed.get(k);
      if (fail && Date.now() - fail < 30000) continue;
      osmTiles.set(k, null);
      osmBusy++; osmStatus();
      getOsmTile(x, y).then((j) => {
        if (j) { osmTiles.set(k, j); rebuildTrails(); }
        else { osmTiles.delete(k); osmFailed.set(k, Date.now()); osmLastFail = Date.now(); clearTimeout(osmRetryT); osmRetryT = setTimeout(loadOsmForView, 31000); }
      }).finally(() => { osmBusy--; osmStatus(); });
    }
    // Speicher schonen: weit entfernte Kacheln vergessen
    if (osmTiles.size > 36) {
      const c = map.getCenter(), cx = lon2fx(c.lng, z), cy = lat2fy(c.lat, z);
      for (const k of [...osmTiles.keys()]) { const [x, y] = k.split('/').map(Number); if (Math.hypot(x - cx, y - cy) > 4) osmTiles.delete(k); }
      rebuildTrails();
    }
  }
  let rebuildT = 0;
  function rebuildTrails() {
    clearTimeout(rebuildT);
    rebuildT = setTimeout(() => {
      if (!map || !map.getSource('trails')) return;
      const seen = new Set(), lines = [], pts = [];
      for (const j of osmTiles.values()) {
        if (!j) continue;
        for (const w of j.ways) {
          const id = w.i + ':' + w.c[0][0] + ',' + w.c[0][1];
          if (seen.has(id)) continue; seen.add(id);
          lines.push({ type: 'Feature', properties: { i: w.i, s: w.s, v: w.v, f: w.f, n: w.n, r: w.r, ro: w.ro, sf: w.sf }, geometry: { type: 'LineString', coordinates: w.c } });
        }
        for (const p of j.pois) {
          if (p.k === 'clb') { const id = 'c' + p.x + ',' + p.y; if (seen.has(id)) continue; seen.add(id); pts.push({ type: 'Feature', properties: { k: 'clb', ct: p.ct, name: p.name || '', x: p.x, y: p.y }, geometry: { type: 'Point', coordinates: [p.x, p.y] } }); continue; }
          if (p.k !== 'spring' && p.k !== 'sos' && !(p.k === 'shelter' && !['public_transport', 'picnic_shelter', 'pavilion', 'sun_shelter', 'field_shelter'].includes(p.st))) continue;
          const id = p.k + p.x + ',' + p.y; if (seen.has(id)) continue; seen.add(id);
          pts.push({ type: 'Feature', properties: { k: p.k, name: p.name || '' }, geometry: { type: 'Point', coordinates: [p.x, p.y] } });
        }
      }
      setSrc('trails', { type: 'FeatureCollection', features: lines });
      for (const o of tr.list) { const id = 'c' + o.x + ',' + o.y; if (seen.has(id)) continue; seen.add(id); pts.push({ type: 'Feature', properties: { k: 'clb', ct: o.ct, name: o.name || '' }, geometry: { type: 'Point', coordinates: [o.x, o.y] } }); }
      setSrc('osmpois', { type: 'FeatureCollection', features: pts });
      buildSki();
      if (activeTour) updateTourGrade();
      if (ar.open && ar.viewPos && !ar.busy) { clearTimeout(ar.reT); ar.reT = setTimeout(() => arRefresh(false), 1200); }
    }, 150);
  }
  function nearestPoi(lng, lat, kinds, maxM, name) {
    let best = null, bd = Infinity;
    for (const j of osmTiles.values()) {
      if (!j) continue;
      for (const p of j.pois) {
        if (!kinds.includes(p.k)) continue;
        let d = dist([lng, lat], [p.x, p.y]);
        if (name && p.name && p.name === name) d *= 0.3;
        if (d < bd) { bd = d; best = p; }
      }
    }
    return bd <= maxM ? best : null;
  }

  // ---------- Hangneigung (aus Höhendaten berechnet, geht offline) ----------
  const SLOPE_COL = [[45, [142, 43, 179]], [40, [227, 38, 28]], [35, [245, 150, 20]], [30, [240, 222, 20]]];
  let slopeCanvas = null;
  async function encodePng(img) {
    if (typeof OffscreenCanvas !== 'undefined') {
      try { const oc = new OffscreenCanvas(img.width, img.height); oc.getContext('2d').putImageData(img, 0, 0); return await (await oc.convertToBlob({ type: 'image/png' })).arrayBuffer(); } catch (e) { /* Fallback */ }
    }
    slopeCanvas = slopeCanvas || document.createElement('canvas');
    slopeCanvas.width = img.width; slopeCanvas.height = img.height;
    slopeCanvas.getContext('2d').putImageData(img, 0, 0);
    const blob = await new Promise((res) => slopeCanvas.toBlob(res, 'image/png'));
    return blob.arrayBuffer();
  }
  maplibregl.addProtocol('slope', async (p) => {
    const [z, x, y] = p.url.slice(8).split('/').map((v) => parseInt(v, 10));
    const t = await demSource.getDemTile(z, x, y);
    const w = t.width, h = t.height, d = t.data;
    const lat = 180 / Math.PI * Math.atan(Math.sinh(Math.PI - 2 * Math.PI * (y + 0.5) / 2 ** z));
    const cell = 40075016.686 * Math.cos(lat * Math.PI / 180) / (w * 2 ** z);
    const img = new ImageData(w, h), o = img.data;
    const g = (xx, yy) => d[Math.min(h - 1, Math.max(0, yy)) * w + Math.min(w - 1, Math.max(0, xx))];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const a = g(i - 1, j - 1), b = g(i, j - 1), c = g(i + 1, j - 1), dd = g(i - 1, j), f = g(i + 1, j), gg = g(i - 1, j + 1), hh = g(i, j + 1), ii = g(i + 1, j + 1);
      const dx = ((c + 2 * f + ii) - (a + 2 * dd + gg)) / (8 * cell), dy = ((gg + 2 * hh + ii) - (a + 2 * b + c)) / (8 * cell);
      const sl = Math.atan(Math.hypot(dx, dy)) * 57.29578;
      if (sl < 30) continue;
      const col = SLOPE_COL.find((q) => sl >= q[0])[1], k = (j * w + i) * 4;
      o[k] = col[0]; o[k + 1] = col[1]; o[k + 2] = col[2]; o[k + 3] = 185;
    }
    return { data: await encodePng(img) };
  });
  let slopeOn = false;
  $('bSlope').onclick = () => {
    if (!map) return;
    slopeOn = !slopeOn;
    map.setLayoutProperty('slope', 'visibility', slopeOn ? 'visible' : 'none');
    $('bSlope').classList.toggle('on', slopeOn);
    $('slopeLeg').classList.toggle('hide', !slopeOn);
    if (slopeOn) { if (map.getZoom() < 11) map.easeTo({ zoom: 12.5, duration: 700 }); toast('Hangneigung an – Richtwert aus ~30-m-Höhendaten'); }
  };

  // ---------- Gehzeit & Schwierigkeit einer Tour ----------
  function walkTime(d, up, down) {
    const h = d / 1000 / 4, v = up / 300 + down / 500;
    return Math.max(h, v) + Math.min(h, v) / 2;
  }
  const fmtDur = (hrs) => { const m = Math.round(hrs * 60 / 5) * 5; const hh = Math.floor(m / 60), mm = m % 60; return hh ? `${hh} h${mm ? ' ' + mm + ' min' : ''}` : `${mm} min`; };
  function segDist(p, a, b) {
    const kx = Math.cos(p[1] * Math.PI / 180) * 111320, ky = 110540;
    const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? -(ax * dx + ay * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + t * dx, ay + t * dy);
  }
  function updateTourGrade() {
    const t = activeTour; if (!t || t.grade) return;
    const C = 0.002, grid = new Map();
    for (const j of osmTiles.values()) {
      if (!j) continue;
      for (const w of j.ways) {
        if (!w.s && !w.f) continue;
        for (let i = 1; i < w.c.length; i++) {
          const a = w.c[i - 1], b = w.c[i];
          const k = Math.floor((a[0] + b[0]) / 2 / C) + ',' + Math.floor((a[1] + b[1]) / 2 / C);
          (grid.get(k) || grid.set(k, []).get(k)).push([a, b, w]);
        }
      }
    }
    if (!grid.size) { $('pGrade').textContent = '–'; return; }
    let maxS = 0, fer = '', hits = 0, n = 0, vis = 0;
    for (let i = 0; i < t.pts.length; i += Math.max(1, Math.floor(t.pts.length / 400))) {
      const p = t.pts[i], gx = Math.floor(p[0] / C), gy = Math.floor(p[1] / C);
      let best = null, bd = 25; n++;
      for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const sg of grid.get((gx + ax) + ',' + (gy + ay)) || []) {
        const dd = segDist(p, sg[0], sg[1]); if (dd < bd) { bd = dd; best = sg[2]; }
      }
      if (best) { hits++; maxS = Math.max(maxS, best.s); if (best.f) fer = best.f; vis = Math.max(vis, best.v); }
    }
    let txt = '–';
    if (hits) txt = (maxS ? 'bis ' + T_INFO[maxS][0] : '') + (fer ? (maxS ? ' + ' : '') + 'Klettersteig' + (fer !== '?' ? ' ' + fer : '') : '');
    $('pGrade').textContent = txt || '–';
    $('pGrade').title = hits / n < 0.5 ? 'nur teilweise bekannt' : '';
  }

  // ---------- Tageslicht ----------
  function sunTimes(date, lat, lng) {
    const rad = Math.PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545, e = rad * 23.4397, J0 = 0.0009;
    const toDays = (d) => d.valueOf() / dayMs - 0.5 + J1970 - J2000, fromJ = (j) => new Date((j + 0.5 - J1970) * dayMs);
    const lw = rad * -lng, phi = rad * lat, d = toDays(date), n = Math.round(d - J0 - lw / (2 * Math.PI));
    const ds = J0 + lw / (2 * Math.PI) + n, M = rad * (357.5291 + 0.98560028 * ds);
    const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(e) * Math.sin(L)), Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const w = Math.acos((Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
    if (isNaN(w)) return null;
    const a = J0 + (w + lw) / (2 * Math.PI) + n, Jset = J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    return { rise: fromJ(Jnoon - (Jset - Jnoon)), set: fromJ(Jset) };
  }
  const hm = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  function updateSun() {
    if (!map) return;
    const ll = lastPos ? [lastPos.coords.longitude, lastPos.coords.latitude] : map.getCenter().toArray();
    const now = new Date(), st = sunTimes(now, ll[1], ll[0]);
    if (!st) { $('sunTxt').textContent = '–'; return; }
    let txt;
    if (now < st.rise) txt = 'Hell ab ' + hm(st.rise);
    else if (now < st.set) { const left = (st.set - now) / 36e5; txt = 'Hell bis ' + hm(st.set) + ' · noch ' + fmtDur(left); $('sun').classList.toggle('late', left < 1.5); }
    else { const tm = sunTimes(new Date(now.getTime() + 864e5), ll[1], ll[0]); txt = 'Dunkel · hell ab ' + hm(tm ? tm.rise : st.rise); }
    if (now < st.rise || now >= st.set) $('sun').classList.add('late');
    $('sunTxt').textContent = txt;
  }
  setInterval(updateSun, 60000);

  // ---------- Notfall ----------
  function dms(v, pos, neg) {
    const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d) * 60 - m) * 60;
    return `${d}° ${m}′ ${s.toFixed(1).replace('.', ',')}″ ${v >= 0 ? pos : neg}`;
  }
  async function renderSos() {
    if (!lastPos) {
      $('sosCoord').textContent = watchId != null ? 'GPS sucht … geh möglichst ins Freie' : 'GPS wird gestartet …';
      $('sosDms').textContent = ''; $('sosMeta').textContent = '';
      return;
    }
    const c = lastPos.coords;
    $('sosCoord').textContent = `${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)}`;
    $('sosDms').textContent = `${dms(c.latitude, 'N', 'S')}   ${dms(c.longitude, 'O', 'W')}`;
    const alt = c.altitude != null && isFinite(c.altitude) ? c.altitude : await elevAt(c.longitude, c.latitude);
    let near = '';
    if (map) {
      const fs = map.queryRenderedFeatures({ layers: ['peaks', 'huts', 'place'].filter((l) => map.getLayer(l)) });
      let bd = Infinity;
      for (const f of fs) {
        const nm = f.properties['name:de'] || f.properties.name_de || f.properties.name; if (!nm || f.geometry.type !== 'Point') continue;
        const dd = dist([c.longitude, c.latitude], f.geometry.coordinates); if (dd < bd) { bd = dd; near = `${fmtDist(dd)} von „${nm}“`; }
      }
    }
    $('sosMeta').textContent = [alt != null ? 'Höhe ca. ' + fmtInt(alt) + ' m' : '', 'Genauigkeit ±' + fmtInt(c.accuracy) + ' m', near, 'GPS von ' + hm(new Date(lastPos.timestamp))].filter(Boolean).join(' · ');
  }
  function sosText() {
    if (!lastPos) return '';
    const c = lastPos.coords;
    return `Notfall – mein Standort: ${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)} (±${Math.round(c.accuracy)} m). Karte: https://www.openstreetmap.org/?mlat=${c.latitude.toFixed(5)}&mlon=${c.longitude.toFixed(5)}#map=16/${c.latitude.toFixed(5)}/${c.longitude.toFixed(5)}`;
  }
  $('bSos').onclick = () => {
    if (watchId == null) $('bLoc').click();
    setSheet('sSos'); renderSos();
  };
  $('bSosShare').onclick = async () => {
    const t = sosText(); if (!t) { toast('Noch kein GPS-Standort'); return; }
    try { if (navigator.share) { await navigator.share({ text: t }); return; } } catch (e) { return; }
    try { await navigator.clipboard.writeText(t); toast('Standort kopiert'); } catch (e) { toast(t, 6000); }
  };
  $('bSosCopy').onclick = async () => {
    const t = sosText(); if (!t) { toast('Noch kein GPS-Standort'); return; }
    try { await navigator.clipboard.writeText(t); toast('Standort kopiert'); } catch (e) { toast(t, 6000); }
  };

  // ---------- Bergwetter ----------
  const WMO = {
    0: ['Klar', 'sun'], 1: ['Überwiegend klar', 'sun'], 2: ['Teils bewölkt', 'part'], 3: ['Bedeckt', 'cloud'], 45: ['Nebel', 'fog'], 48: ['Nebel mit Reif', 'fog'],
    51: ['Leichter Niesel', 'rain'], 53: ['Niesel', 'rain'], 55: ['Starker Niesel', 'rain'], 56: ['Gefrierender Niesel', 'rain'], 57: ['Gefrierender Niesel', 'rain'],
    61: ['Leichter Regen', 'rain'], 63: ['Regen', 'rain'], 65: ['Starker Regen', 'rain'], 66: ['Gefrierender Regen', 'rain'], 67: ['Gefrierender Regen', 'rain'],
    71: ['Leichter Schneefall', 'snow'], 73: ['Schneefall', 'snow'], 75: ['Starker Schneefall', 'snow'], 77: ['Schneegriesel', 'snow'],
    80: ['Regenschauer', 'rain'], 81: ['Regenschauer', 'rain'], 82: ['Heftige Schauer', 'rain'], 85: ['Schneeschauer', 'snow'], 86: ['Starke Schneeschauer', 'snow'],
    95: ['Gewitter', 'storm'], 96: ['Gewitter mit Hagel', 'storm'], 99: ['Schweres Gewitter', 'storm'],
  };
  const WXI = {
    sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5" fill="#ffc83d"/><g stroke="#ffc83d" stroke-width="2" stroke-linecap="round"><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3M4.6 4.6l2.1 2.1M17.3 17.3l2.1 2.1M4.6 19.4l2.1-2.1M17.3 6.7l2.1-2.1"/></g></svg>',
    part: '<svg viewBox="0 0 24 24"><circle cx="9" cy="9" r="4.5" fill="#ffc83d"/><path d="M8 20h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.4 1.5A3.3 3.3 0 0 0 8 20Z" fill="#dfe6ea"/></svg>',
    cloud: '<svg viewBox="0 0 24 24"><path d="M6.5 19h11a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.5 2A3.6 3.6 0 0 0 6.5 19Z" fill="#b8c3c9"/></svg>',
    fog: '<svg viewBox="0 0 24 24" stroke="#b8c3c9" stroke-width="2.2" stroke-linecap="round"><path d="M3 8h18M5 12h14M3 16h18M7 20h10"/></svg>',
    rain: '<svg viewBox="0 0 24 24"><path d="M6.5 15h11a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.5 2A3.6 3.6 0 0 0 6.5 15Z" fill="#b8c3c9"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3" stroke="#4aa3ff" stroke-width="2" stroke-linecap="round"/></svg>',
    snow: '<svg viewBox="0 0 24 24"><path d="M6.5 15h11a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.5 2A3.6 3.6 0 0 0 6.5 15Z" fill="#b8c3c9"/><g fill="#fff"><circle cx="8" cy="19" r="1.4"/><circle cx="12" cy="21" r="1.4"/><circle cx="16" cy="19" r="1.4"/></g></svg>',
    storm: '<svg viewBox="0 0 24 24"><path d="M6.5 14h11a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.5 2A3.6 3.6 0 0 0 6.5 14Z" fill="#8e9aa1"/><path d="M12.5 14 10 18.5h3L11 23" stroke="#ffc83d" stroke-width="2" fill="none" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  };
  const wx = (code) => WMO[code] || ['–', 'cloud'];
  let wxTarget = null; // {lng, lat, label}
  async function loadWeather(force) {
    const box = $('wxBox');
    let tgt = wxTarget;
    if (!tgt) {
      if (lastPos) tgt = { lng: lastPos.coords.longitude, lat: lastPos.coords.latitude, label: 'Dein Standort' };
      else if (map) { const c = map.getCenter(); tgt = { lng: c.lng, lat: c.lat, label: 'Kartenmitte' }; }
      else return;
    }
    const ele = await elevAt(tgt.lng, tgt.lat);
    $('wxWhere').textContent = `${tgt.label}${ele != null ? ' · auf ' + fmtInt(ele) + ' m' : ''}`;
    const old = ls.get('bk-wx', null);
    const near = old && dist([old.lng, old.lat], [tgt.lng, tgt.lat]) < 3000 && Math.abs((old.ele || 0) - (ele || 0)) < 250;
    if (!force && near && Date.now() - old.t < 30 * 60e3) { renderWeather(old); return; }
    if (navigator.onLine === false) { if (old) renderWeather(old, true); else box.innerHTML = '<div class="empty">Offline – noch kein Wetter gespeichert. Lade es vor der Tour einmal mit Netz.</div>'; return; }
    box.innerHTML = '<div class="empty">Wetter wird geladen …</div>';
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${tgt.lat.toFixed(4)}&longitude=${tgt.lng.toFixed(4)}${ele != null ? '&elevation=' + Math.round(ele) : ''}`
      + '&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,freezing_level_height,cape'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max&timezone=auto&forecast_days=3';
    try {
      let j, src = 'Open-Meteo';
      try {
        const r = await netFetch(url, null, 15000);
        if (!r.ok) throw new Error(r.status);
        j = await r.json();
        if (!j.hourly) throw new Error('leer');
      } catch (e1) {
        // Ersatzquelle, falls Open-Meteo gerade nicht antwortet: Wetterdienst Norwegen (MET)
        j = await metWeather(tgt.lat, tgt.lng, ele); src = 'MET Norway';
      }
      const data = { t: Date.now(), lng: tgt.lng, lat: tgt.lat, ele, label: tgt.label, j, src };
      ls.set('bk-wx', data); renderWeather(data);
    } catch (e) {
      if (old) renderWeather(old, true); else box.innerHTML = '<div class="empty">Wetter gerade nicht erreichbar. Später nochmal probieren.</div>';
    }
  }
  const MET_CODE = (sym) => {
    const s2 = String(sym || '').replace(/_(day|night|polartwilight)$/, '');
    if (/thunder/.test(s2)) return 95;
    return { clearsky: 0, fair: 1, partlycloudy: 2, cloudy: 3, fog: 45, lightrain: 61, rain: 63, heavyrain: 65, lightrainshowers: 80, rainshowers: 81, heavyrainshowers: 82,
      lightsleet: 66, sleet: 66, heavysleet: 67, lightsleetshowers: 66, sleetshowers: 66, heavysleetshowers: 67, lightsnow: 71, snow: 73, heavysnow: 75,
      lightsnowshowers: 85, snowshowers: 85, heavysnowshowers: 86 }[s2] ?? 3;
  };
  async function metWeather(lat, lng, ele) {
    const r = await netFetch(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}${ele != null ? '&altitude=' + Math.round(ele) : ''}`, null, 15000);
    if (!r.ok) throw new Error(r.status);
    const ts = (await r.json()).properties.timeseries.filter((x) => x.data.next_1_hours).slice(0, 72);
    const h = { time: [], temperature_2m: [], apparent_temperature: [], precipitation_probability: [], precipitation: [], weather_code: [], wind_speed_10m: [], wind_gusts_10m: [], freezing_level_height: [], cape: [] };
    for (const x of ts) {
      const d = x.data.instant.details, n1 = x.data.next_1_hours;
      h.time.push(x.time); h.temperature_2m.push(d.air_temperature);
      h.apparent_temperature.push(d.apparent_air_temperature != null ? d.apparent_air_temperature : d.air_temperature);
      h.precipitation_probability.push(n1.details.probability_of_precipitation != null ? Math.round(n1.details.probability_of_precipitation) : null);
      h.precipitation.push(n1.details.precipitation_amount || 0); h.weather_code.push(MET_CODE(n1.summary.symbol_code));
      h.wind_speed_10m.push(d.wind_speed * 3.6); h.wind_gusts_10m.push(d.wind_speed_of_gust != null ? d.wind_speed_of_gust * 3.6 : null);
      h.freezing_level_height.push(null); h.cape.push(null);
    }
    const days = new Map();
    h.time.forEach((t, i) => {
      const dt = new Date(t), k = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
      const o = days.get(k) || { t: [], p: 0, codes: [] }; o.t.push(h.temperature_2m[i]); o.p += h.precipitation[i]; o.codes.push(h.weather_code[i]); days.set(k, o);
    });
    const dk = [...days.keys()].slice(0, 3);
    const worst = (c) => c.slice().sort((a, b) => b - a)[Math.floor(c.length / 3)];
    return { hourly: h, daily: { time: dk, weather_code: dk.map((k) => worst(days.get(k).codes)), temperature_2m_max: dk.map((k) => Math.max(...days.get(k).t)),
      temperature_2m_min: dk.map((k) => Math.min(...days.get(k).t)), precipitation_sum: dk.map((k) => days.get(k).p), precipitation_probability_max: dk.map(() => null), wind_gusts_10m_max: dk.map(() => null) } };
  }
  function renderWeather(data, stale) {
    const j = data.j, h = j.hourly, box = $('wxBox');
    const now = Date.now();
    let i0 = h.time.findIndex((t) => new Date(t).getTime() > now - 36e5);
    if (i0 < 0) i0 = 0;
    const rng = [...Array(12).keys()].map((k) => i0 + k).filter((k) => k < h.time.length);
    const warn = [];
    const storm = rng.find((k) => h.weather_code[k] >= 95);
    const capeK = rng.find((k) => (h.cape[k] || 0) >= 800 && (h.precipitation_probability[k] || 0) >= 30);
    if (storm != null) warn.push(['r', `Gewitter möglich ab ${hm(new Date(h.time[storm]))} Uhr – Grate und Gipfel meiden`]);
    else if (capeK != null) warn.push(['o', `Gewitterneigung ab ${hm(new Date(h.time[capeK]))} Uhr – Himmel im Blick behalten`]);
    const gust = Math.max(...rng.map((k) => h.wind_gusts_10m[k] || 0));
    if (gust >= 60) warn.push(['r', `Sturmböen bis ${fmtInt(gust)} km/h`]);
    else if (gust >= 40) warn.push(['o', `Starker Wind, Böen bis ${fmtInt(gust)} km/h`]);
    const pr = rng.reduce((a, k) => a + (h.precipitation[k] || 0), 0);
    if (pr >= 3) warn.push(['o', `${pr.toLocaleString('de-DE', { maximumFractionDigits: 0 })} mm Niederschlag in den nächsten 12 Std`]);
    const fz = h.freezing_level_height[i0];
    if (fz != null && data.ele != null && fz < data.ele) warn.push(['b', `Nullgradgrenze (${fmtInt(fz)} m) liegt unter dir – Glätte, Schnee möglich`]);
    if (rng.some((k) => h.weather_code[k] === 45 || h.weather_code[k] === 48)) warn.push(['b', 'Nebel möglich – Orientierung schwierig']);
    const c = wx(h.weather_code[i0]);
    box.innerHTML = `
      ${stale ? `<p class="warn">Offline – letzter Stand von ${new Date(data.t).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</p>` : ''}
      <div class="wxnow"><div class="wxi big">${WXI[c[1]]}</div><div><b>${Math.round(h.temperature_2m[i0])}°</b><span>${esc(c[0])} · gefühlt ${Math.round(h.apparent_temperature[i0])}°</span>
      <span>Wind ${fmtInt(h.wind_speed_10m[i0])} km/h${h.wind_gusts_10m[i0] != null ? ', Böen ' + fmtInt(h.wind_gusts_10m[i0]) : ''}${fz != null ? ' · 0°-Grenze ' + fmtInt(fz) + ' m' : ''}</span></div></div>
      ${warn.length ? `<div class="warns">${warn.map((w) => `<div class="wn ${w[0]}">${esc(w[1])}</div>`).join('')}</div>` : '<div class="wn g">Keine Warnungen für die nächsten 12 Std</div>'}
      <div class="hours">${rng.map((k) => { const w2 = wx(h.weather_code[k]); return `<div class="hr"><span>${new Date(h.time[k]).getHours()} Uhr</span><div class="wxi">${WXI[w2[1]]}</div><b>${Math.round(h.temperature_2m[k])}°</b><span class="rp">${h.precipitation_probability[k] != null ? h.precipitation_probability[k] + ' %' : (h.precipitation[k] ? (Math.round(h.precipitation[k] * 10) / 10).toLocaleString('de-DE') + ' mm' : '')}</span><span>${fmtInt(h.wind_gusts_10m[k] != null ? h.wind_gusts_10m[k] : h.wind_speed_10m[k])}</span></div>`; }).join('')}</div>
      <div class="hrl"><span>${h.precipitation_probability[i0] != null ? 'Regen-Wahrscheinlichkeit' : 'Niederschlag'} · ${h.wind_gusts_10m[i0] != null ? 'Böen' : 'Wind'} in km/h</span></div>
      <div class="days">${j.daily.time.map((t, k) => { const w2 = wx(j.daily.weather_code[k]); return `<div class="day"><b>${k === 0 ? 'Heute' : new Date(t).toLocaleDateString('de-DE', { weekday: 'long' })}</b><div class="wxi">${WXI[w2[1]]}</div><span class="dt">${esc(w2[0])}</span><span>${Math.round(j.daily.temperature_2m_min[k])}° / ${Math.round(j.daily.temperature_2m_max[k])}°</span><span>${j.daily.precipitation_probability_max[k] != null ? j.daily.precipitation_probability_max[k] + ' %' : ''}</span></div>`; }).join('')}</div>
      <p class="note">Stand ${hm(new Date(data.t))} · Daten: ${esc(data.src || 'Open-Meteo')} (für ${data.ele != null ? fmtInt(data.ele) + ' m' : 'diese Höhe'} umgerechnet)</p>`;
  }
  $('bWxRefresh').onclick = () => { wxTarget = null; loadWeather(true); };

  // ---------- Lawinenlagebericht (Tirol, Südtirol, Trentino) ----------
  const DANGER = { low: [1, 'gering', '#ccff66'], moderate: [2, 'mäßig', '#ffff00'], considerable: [3, 'erheblich', '#ff9900'], high: [4, 'groß', '#ff0000'], very_high: [5, 'sehr groß', '#a00000'], no_snow: [0, 'kein Schnee', '#9aa'], no_rating: [0, 'keine Einstufung', '#9aa'] };
  const PROB = { new_snow: 'Neuschnee', wind_slab: 'Triebschnee', persistent_weak_layers: 'Altschnee', wet_snow: 'Nassschnee', gliding_snow: 'Gleitschnee', cornices: 'Wechten', favourable_situation: 'Günstige Situation', no_distinct_avalanche_problem: 'Kein ausgeprägtes Problem' };
  const ASP = { N: 'N', NE: 'NO', E: 'O', SE: 'SO', S: 'S', SW: 'SW', W: 'W', NW: 'NW' };
  const strip = (s) => String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const elevTxt = (e) => !e ? '' : e.lowerBound ? `über ${e.lowerBound.replace('treeline', 'Waldgrenze')}${/\d/.test(e.lowerBound) ? ' m' : ''}` : e.upperBound ? `unter ${e.upperBound.replace('treeline', 'Waldgrenze')}${/\d/.test(e.upperBound) ? ' m' : ''}` : '';
  async function loadAvalanche(force) {
    const box = $('lwBox');
    const old = ls.get('bk-lw', null);
    if (!force && old && Date.now() - old.t < 60 * 60e3) { renderAvalanche(old); return; }
    if (navigator.onLine === false) { if (old) renderAvalanche(old, true); else box.innerHTML = '<div class="empty">Offline – noch kein Lawinenbericht gespeichert.</div>'; return; }
    box.innerHTML = '<div class="empty">Lawinenbericht wird geladen …</div>';
    try {
      const r = await netFetch('https://avalanche.report/bulletins/latest/EUREGIO_de_CAAMLv6.json', null, 15000);
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      const bs = (j.bulletins || []).map((b) => ({
        id: b.bulletinID, from: b.validTime && b.validTime.startTime, to: b.validTime && b.validTime.endTime,
        regions: (b.regions || []).map((x) => [x.regionID, x.name]),
        dr: (b.dangerRatings || []).map((d) => [d.mainValue, elevTxt(d.elevation), d.validTimePeriod]),
        pr: (b.avalancheProblems || []).map((p) => [p.problemType, elevTxt(p.elevation), (p.aspects || []).map((a) => ASP[a] || a).join(' '), p.validTimePeriod]),
        hl: strip(b.highlights), act: strip(b.avalancheActivity && (b.avalancheActivity.highlights + ' ' + (b.avalancheActivity.comment || ''))),
        snow: strip(b.snowpackStructure && b.snowpackStructure.comment), tend: strip(b.tendency && b.tendency[0] && b.tendency[0].highlights),
      }));
      const data = { t: Date.now(), bs };
      ls.set('bk-lw', data); renderAvalanche(data);
    } catch (e) {
      if (old) renderAvalanche(old, true); else box.innerHTML = '<div class="empty">Lawinenbericht gerade nicht erreichbar.</div>';
    }
  }
  function renderAvalanche(data, stale) {
    const box = $('lwBox');
    if (!data.bs.length) { box.innerHTML = '<div class="empty">Zurzeit gibt es keinen Lawinenbericht (außerhalb der Wintersaison).</div>'; return; }
    const all = []; for (const b of data.bs) for (const r of b.regions) all.push(r);
    all.sort((a, b) => a[1].localeCompare(b[1], 'de'));
    const sel = ls.get('bk-lw-region', '');
    const b = data.bs.find((x) => x.regions.some((r) => r[0] === sel));
    const opts = '<option value="">Region wählen …</option>' + all.map((r) => `<option value="${esc(r[0])}"${r[0] === sel ? ' selected' : ''}>${esc(r[1])}</option>`).join('');
    let html = `${stale ? `<p class="warn">Offline – letzter Stand von ${new Date(data.t).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</p>` : ''}
      <select id="lwSel" class="sel">${opts}</select>`;
    if (!b) {
      const max = Math.max(...data.bs.flatMap((x) => x.dr.map((d) => (DANGER[d[0]] || [0])[0])));
      html += `<p class="sub" style="margin-top:8px">Wähl deine Region (z. B. „Stubaier Alpen Mitte“). Höchste Stufe heute im Gebiet: <b>${max}</b>.</p>`;
    } else {
      const top = b.dr.reduce((m, d) => Math.max(m, (DANGER[d[0]] || [0])[0]), 0);
      const topD = Object.values(DANGER).find((d) => d[0] === top) || DANGER.no_rating;
      html += `<div class="lw"><div class="lvl" style="background:${topD[2]}">${top || '–'}</div><div><b>Gefahrenstufe ${top} – ${topD[1]}</b>
        ${b.dr.length > 1 ? b.dr.map((d) => `<span>${esc(d[1] || 'alle Höhen')}: ${(DANGER[d[0]] || DANGER.no_rating)[0]} – ${(DANGER[d[0]] || DANGER.no_rating)[1]}${d[2] && d[2] !== 'all_day' ? (d[2] === 'earlier' ? ' (vormittags)' : ' (nachmittags)') : ''}</span>`).join('') : ''}
        <span>gültig bis ${new Date(b.to).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</span></div></div>
        ${b.pr.length ? `<div class="probs">${b.pr.map((p) => `<div class="pb"><b>${esc(PROB[p[0]] || p[0])}</b><span>${esc([p[1], p[2] ? 'Hänge: ' + p[2] : ''].filter(Boolean).join(' · '))}</span></div>`).join('')}</div>` : ''}
        ${b.hl ? `<p class="lwt"><b>${esc(b.hl)}</b></p>` : ''}
        <details class="lwd"><summary>Ganzer Bericht</summary>${b.act ? `<p>${esc(b.act)}</p>` : ''}${b.snow ? `<p><b>Schneedecke:</b> ${esc(b.snow)}</p>` : ''}${b.tend ? `<p><b>Tendenz:</b> ${esc(b.tend)}</p>` : ''}</details>`;
    }
    html += `<p class="note">Quelle: Lawinenwarndienste Tirol · Südtirol · Trentino (<a href="https://avalanche.report" target="_blank" rel="noopener">avalanche.report</a>). Für andere Gebiete: <a href="https://www.lawinen-warnung.eu" target="_blank" rel="noopener">lawinen-warnung.eu</a></p>`;
    box.innerHTML = html;
    $('lwSel').onchange = (e) => { ls.set('bk-lw-region', e.target.value); renderAvalanche(data, stale); };
  }
  $('bLwRefresh').onclick = () => loadAvalanche(true);


  // ---------- Navigation auf der Tour ----------
  let nav = ls.get('bk-nav', null), navAlong = null, offCount = 0, lastAlarm = 0, wakeLock = null, wakeWanted = false, actx = null;
  function beep() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const t0 = actx.currentTime;
      for (const [dt, f] of [[0, 880], [0.45, 660], [0.9, 880]]) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = f; o.connect(g); g.connect(actx.destination);
        g.gain.setValueAtTime(0.0001, t0 + dt); g.gain.exponentialRampToValueAtTime(0.5, t0 + dt + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.32);
        o.start(t0 + dt); o.stop(t0 + dt + 0.35);
      }
    } catch (e) { /* kein Ton möglich */ }
  }
  function unlockAudio() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'transient'; } catch (e) { /* */ }
    try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); const b = actx.createBuffer(1, 1, 22050), s2 = actx.createBufferSource(); s2.buffer = b; s2.connect(actx.destination); s2.start(0); actx.resume(); } catch (e) { /* */ }
  }
  async function requestWake() {
    if (!wakeWanted || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch (e) { /* nicht erlaubt */ }
  }
  $('bWake').onclick = async () => {
    wakeWanted = !wakeWanted;
    if (wakeWanted) { await requestWake(); if (!wakeLock) toast('Dein iPhone lässt das hier leider nicht zu'); }
    else if (wakeLock) { try { await wakeLock.release(); } catch (e) { /* */ } wakeLock = null; }
    $('bWake').classList.toggle('on', wakeWanted && !!wakeLock);
    $('bWake').textContent = wakeWanted && wakeLock ? 'Bildschirm bleibt an' : 'Bildschirm an lassen';
  };

  // Punkt auf der Route finden (mit Gedächtnis, damit Hin- und Rückweg nicht verwechselt werden)
  function locateOnRoute(lng, lat) {
    const pts = activeTour.pts, cum = prof.cum;
    let best = null;
    const cands = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const kx = Math.cos(lat * Math.PI / 180) * 111320, ky = 110540;
      const ax = (a[0] - lng) * kx, ay = (a[1] - lat) * ky, bx = (b[0] - lng) * kx, by = (b[1] - lat) * ky;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      let t = l2 ? -(ax * dx + ay * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      cands.push([d, cum[i - 1] + t * (cum[i] - cum[i - 1])]);
    }
    const minD = Math.min(...cands.map((c) => c[0]));
    const near = cands.filter((c) => c[0] <= minD + 40);
    const prev = nav && nav.along != null ? nav.along : 0;
    for (const c of near) { const score = Math.abs(c[1] - prev) + (c[1] < prev - 150 ? 2000 : 0); if (!best || score < best.score) best = { d: c[0], along: c[1], score }; }
    return best;
  }
  function climbFrom(along) {
    const pts = activeTour.pts, cum = prof.cum;
    let up = 0, down = 0, ref = null;
    for (let i = 0; i < pts.length; i++) {
      if (cum[i] < along) continue;
      const e = pts[i][2]; if (e == null) continue;
      if (ref == null) ref = e; else if (e - ref >= 5) { up += e - ref; ref = e; } else if (ref - e >= 5) { down += ref - e; ref = e; }
    }
    return { up, down };
  }
  function navUpdate(p) {
    if (!nav || !activeTour || !prof || activeTour.id !== nav.id) return;
    const c = p.coords, now = Date.now();
    // Spur: alle 2 Minuten oder 80 m einen Punkt merken
    const cp = nav.cp, last = cp[cp.length - 1];
    if (!last || now - last[0] > 120000 || dist([last[1], last[2]], [c.longitude, c.latitude]) > 80) {
      cp.push([now, +c.longitude.toFixed(5), +c.latitude.toFixed(5), c.altitude != null ? Math.round(c.altitude) : null]);
      if (cp.length > 3000) cp.splice(0, cp.length - 3000);
    }
    const loc = locateOnRoute(c.longitude, c.latitude);
    if (!loc) return;
    if (c.accuracy < 80) nav.along = loc.along;
    navAlong = nav.along != null ? nav.along : loc.along;
    ls.set('bk-nav', nav);
    drawSpur();
    const total = prof.d, left = Math.max(0, total - navAlong);
    const rest = climbFrom(navAlong), done = { up: activeTour.up - rest.up, down: activeTour.down - rest.down };
    // Tempo aus dem bisherigen Weg (Pausen eingerechnet)
    let factor = 1;
    const planDone = walkTime(navAlong, Math.max(0, done.up), Math.max(0, done.down)), elapsed = (now - nav.start) / 36e5;
    if (navAlong > 1000 && elapsed > 0.4 && planDone > 0.2) factor = Math.max(0.6, Math.min(2.2, elapsed / planDone));
    const restH = activeTour.kind === 'ski' && activeTour.time ? activeTour.time * left / Math.max(1, total) : walkTime(left, rest.up, rest.down) * factor;
    const eta = new Date(now + restH * 36e5);
    const endPt = activeTour.pts[activeTour.pts.length - 1];
    const st = sunTimes(eta, endPt[1], endPt[0]);
    $('nProg').textContent = `${fmtDist(navAlong)} von ${fmtDist(total)} geschafft`;
    $('nFix').textContent = 'Stand ' + hm(new Date(p.timestamp || now));
    $('nLeft').textContent = left < 30 ? 'Ziel!' : fmtDist(left);
    $('nUp').textContent = `↑ ${fmtInt(rest.up)} m`;
    $('nEta').textContent = left < 30 ? '–' : hm(eta);
    const w = $('nWarn');
    let cls = 'g', txt;
    if (left < 30) txt = 'Du bist am Ziel – gute Tour!';
    else if (st && eta > st.set) { cls = 'r'; txt = `Ankunft ca. ${fmtDur((eta - st.set) / 36e5)} nach Sonnenuntergang (${hm(st.set)}) – Stirnlampe? Umkehren prüfen.`; }
    else if (st && st.set - eta < 45 * 60e3) { cls = 'o'; txt = `Knapp: Ankunft nur ${fmtDur((st.set - eta) / 36e5)} vor Sonnenuntergang (${hm(st.set)}).`; }
    else if (st && now < st.rise.getTime()) { cls = 'o'; txt = `Noch dunkel – hell ab ${hm(st.rise)}. Stirnlampe dabei?`; }
    else txt = `Gut in der Zeit${st ? ' – hell bis ' + hm(st.set) : ''}${factor !== 1 ? ` · dein Tempo: ${factor < 1 ? 'schneller' : 'langsamer'} als geplant` : ''}.`;
    if (loc.d > 60 && c.accuracy < 60) {
      offCount++;
      cls = 'r'; txt = `Du bist ${fmtInt(loc.d)} m neben der Route! ` + txt;
      if (offCount >= 2 && now - lastAlarm > 180000) { lastAlarm = now; beep(); toast(`Achtung: ${fmtInt(loc.d)} m neben der Route`, 5000); }
    } else offCount = 0;
    w.className = 'wn ' + cls; w.textContent = txt;
    drawProfile(-1);
  }
  function drawSpur() {
    if (!map || !map.getSource('spur') || !nav) return;
    const c = nav.cp.map((x) => [x[1], x[2]]);
    setSrc('spur', c.length > 1 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } } : EMPTY);
    setSrc('spurpts', { type: 'FeatureCollection', features: c.map((x) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: x } })) });
  }
  function navUi() {
    const on = !!(nav && activeTour && nav.id === activeTour.id);
    $('bNavStart').textContent = activeTour && activeTour.kind === 'ski' ? 'Route mit GPS verfolgen' : 'Tour starten';
    $('nav').classList.toggle('hide', !on);
    $('profile').querySelector('.stats').classList.toggle('hide', on);
    $('bNavStart').classList.toggle('hide', on);
    $('navBtns').classList.toggle('hide', !on);
    requestAnimationFrame(() => drawProfile(-1));
  }
  function navStart() {
    if (!activeTour) return;
    unlockAudio();
    nav = { id: activeTour.id, start: Date.now(), cp: [], along: null };
    ls.set('bk-nav', nav); navAlong = null; offCount = 0;
    if (watchId == null) { follow = true; gpsStart(); locBtn(); }
    else if (lastPos) navUpdate(lastPos);
    $('nProg').textContent = 'GPS sucht …'; $('nLeft').textContent = '–'; $('nUp').textContent = '–'; $('nEta').textContent = '–';
    $('nWarn').className = 'wn g'; $('nWarn').textContent = 'Steck das Handy ruhig weg. Wenn du die App öffnest, siehst du sofort, wo du bist.';
    navUi();
  }
  function navStop() {
    const n = nav; nav = null; navAlong = null; ls.set('bk-nav', null);
    if (wakeLock) { try { wakeLock.release(); } catch (e) { /* */ } wakeLock = null; } wakeWanted = false;
    if (map && map.getSource('spur')) { setSrc('spur', EMPTY); setSrc('spurpts', EMPTY); }
    if (n && n.cp.length > 1) { lastSpur = n; toast('Tour beendet – deine Spur kannst du unter „Touren“ teilen', 4000); ls.set('bk-lastspur', n); }
    navUi();
  }
  let lastSpur = ls.get('bk-lastspur', null);
  $('bNavStart').onclick = navStart;
  $('bProfEdit').onclick = () => { if (activeTour) editTour(activeTour); };
  $('bPlanNew').onclick = () => planOpen({});
  $('pName').onclick = () => { $('profile').classList.toggle('mini'); drawProfile(-1); };
  $('bSpurShare').onclick = shareSpur;
  $('bNavStop').onclick = () => {
    const b = $('bNavStop');
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Sicher?'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Beenden'; }, 3000); return; }
    b.dataset.sure = ''; b.textContent = 'Beenden'; navStop();
  };
  function spurGpx(n) {
    const pts = n.cp.map((x) => `<trkpt lat="${x[2]}" lon="${x[1]}">${x[3] != null ? `<ele>${x[3]}</ele>` : ''}<time>${new Date(x[0]).toISOString()}</time></trkpt>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Bergkarte" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Meine Spur ${new Date(n.start).toLocaleDateString('de-DE')}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>`;
  }
  async function shareSpur() {
    if (!lastSpur) return;
    const name = `Spur-${new Date(lastSpur.start).toISOString().slice(0, 10)}.gpx`;
    const file = new File([spurGpx(lastSpur)], name, { type: 'application/gpx+xml' });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; } } catch (e) { return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }

  // App wieder geöffnet → sofort neue Position holen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (watchId != null) gpsOnce(0);
    requestWake(); updateSun();
    if (nav && map && lastPos) map.easeTo({ center: [lastPos.coords.longitude, lastPos.coords.latitude], duration: 500 });
  });
  function navResume() {
    if (!nav) return;
    const t = tours().find((x) => x.id === nav.id);
    if (!t) { nav = null; ls.set('bk-nav', null); return; }
    if (!activeTour || activeTour.id !== t.id) showTour(t, false);
    drawSpur(); navUi();
    if (watchId == null) { follow = true; gpsStart(); locBtn(); }
  }

  // ---------- Sparmodus ----------
  function saverUi() { const on = ls.get('bk-saver', false); $('bSaver').classList.toggle('on', on); $('bSaver').textContent = on ? 'Sparmodus: an' : 'Sparmodus: aus'; }
  $('bSaver').onclick = () => {
    ls.set('bk-saver', !ls.get('bk-saver', false)); saverUi();
    if (watchId != null) { const f = follow; stopLoc(); follow = f; gpsStart(); locBtn(); }
    toast(ls.get('bk-saver', false) ? 'Sparmodus an: GPS nur alle 90 Sek. und beim Öffnen' : 'Sparmodus aus: GPS dauerhaft, solange die App offen ist');
  };
  saverUi();


  // ---------- Satellit / Luftbild (online) ----------
  let blankPng = null;
  async function transparentTile() { if (!blankPng) blankPng = await encodePng(new ImageData(256, 256)); return blankPng.slice(0); }
  maplibregl.addProtocol('sat', async (p, ac) => {
    const [src, zs, xs, ys] = p.url.slice(6).split('/'), Z = +zs, X = +xs, Y = +ys;
    let url;
    if (src === 'at') url = `https://maps.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${Z}/${Y}/${X}.jpeg`;
    else {
      const Rr = 20037508.342789244, sz = 2 * Rr / 2 ** Z, minx = -Rr + X * sz, maxy = Rr - Y * sz;
      url = `https://geoservices.bayern.de/od/wms/dop/v1/dop40?service=WMS&version=1.1.1&request=GetMap&layers=by_dop40c&styles=&srs=EPSG:3857&bbox=${minx},${maxy - sz},${minx + sz},${maxy}&width=256&height=256&format=image/jpeg`;
    }
    const r = await _fetch(url, { signal: ac && ac.signal, mode: 'cors', credentials: 'omit' });
    if (!r.ok) return { data: await transparentTile() };
    const buf = await r.arrayBuffer();
    if (buf.byteLength < 3500) return { data: await transparentTile() };
    try {
      // Weiße Flächen außerhalb des Landes durchsichtig machen, damit das Nachbarland-Bild darunter sichtbar bleibt
      const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
      const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
      const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const img = g.getImageData(0, 0, bmp.width, bmp.height), d = img.data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] >= 252 && d[i + 1] >= 252 && d[i + 2] >= 252) n++;
      if (n < d.length / 4 * 0.004) return { data: buf };
      for (let i = 0; i < d.length; i += 4) if (d[i] >= 249 && d[i + 1] >= 249 && d[i + 2] >= 249) d[i + 3] = 0;
      return { data: await encodePng(img) };
    } catch (e) { return { data: buf }; }
  });
  const SAT_LAYERS = ['sat-eox', 'sat-ch', 'sat-by', 'sat-at'];
  const MAP_FILLS = ['farm', 'grass', 'wet', 'wood', 'rock', 'ice', 'ice-line', 'resid', 'water', 'building', 'hillshade'];
  const LABELS = ['peaks', 'place', 'huts', 'saddle', 'shelter', 'water-name', 'waterway-name', 'road-name', 'path-name', 'aerial-name', 'contour-label', 'springs', 'trk-wpt'];
  const WHITE_TEXT = ['peaks', 'place', 'saddle', 'water-name', 'waterway-name', 'road-name', 'aerial-name', 'contour-label'];
  const orig = {};
  let satOn = false;
  function setSat(on, quiet) {
    if (!map) return;
    satOn = on; ls.set('bk-sat', on);
    const vis = (l, v) => { if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none'); };
    const paint = (l, k, v) => {
      if (!map.getLayer(l)) return;
      const key = l + '|' + k;
      if (!(key in orig)) orig[key] = map.getPaintProperty(l, k);
      map.setPaintProperty(l, k, v === undefined ? orig[key] : v);
    };
    SAT_LAYERS.forEach((l) => vis(l, on));
    MAP_FILLS.forEach((l) => vis(l, !on));
    LABELS.forEach((l) => paint(l, 'text-halo-color', on ? 'rgba(10,14,16,0.8)' : undefined));
    WHITE_TEXT.forEach((l) => paint(l, 'text-color', on ? '#ffffff' : undefined));
    paint('huts', 'text-color', on ? '#ffd2c8' : undefined);
    paint('path-name', 'text-color', on ? '#ffd2c8' : undefined);
    paint('contour', 'line-color', on ? '#ffffff' : undefined);
    paint('contour', 'line-opacity', on ? ['match', ['get', 'level'], 1, 0.45, 0.22] : undefined);
    paint('road', 'line-opacity', on ? 0.75 : undefined);
    paint('road-case', 'line-opacity', on ? 0.4 : undefined);
    paint('path', 'line-color', on ? '#ff5a4a' : undefined);
    paint('track', 'line-color', on ? '#f3d9a4' : undefined);
    paint('aerialway', 'line-color', on ? '#ffffff' : undefined);
    paint('aerialway-dots', 'line-color', on ? '#ffffff' : undefined);
    document.querySelectorAll('#layerSeg button').forEach((b) => b.classList.toggle('on', (b.dataset.l === 'sat') === on));
    if (on && !quiet) {
      if (navigator.onLine === false) toast('Satellit braucht Internet – offline siehst du die normale Karte');
      else if (!is3d) toast('Tipp: Mit „3D“ wirkt es wie Google Earth');
    }
  }
  document.querySelectorAll('#layerSeg button').forEach((b) => b.onclick = () => setSat(b.dataset.l === 'sat'));
  addEventListener('offline', () => { if (satOn) { setSat(false, true); toast('Offline – zurück zur normalen Karte'); } });


  // ---------- Ski-Modus: Pisten, Lifte, Skirouten, Rodelbahnen ----------
  const LIFT_T = { cable_car: 'Pendelbahn', gondola: 'Gondelbahn', mixed_lift: 'Kombibahn', chair_lift: 'Sessellift', drag_lift: 'Schlepplift', 't-bar': 'Schlepplift (Bügel)',
    'j-bar': 'Schlepplift (Anker)', platter: 'Tellerlift', rope_tow: 'Seillift', magic_carpet: 'Förderband', funicular: 'Standseilbahn', zip_line: 'Seilrutsche' };
  const LIFT_SP = { cable_car: 8, gondola: 5, mixed_lift: 5, chair_lift: 3.5, drag_lift: 3, 't-bar': 3, 'j-bar': 3, platter: 3, rope_tow: 2, magic_carpet: 0.8, funicular: 7 };
  const DF_INFO = [['Piste', 'Schwierigkeit nicht eingetragen', '#5f6f7e'], ['Grün', 'sehr leicht (Anfänger)', '#2e9e4f'], ['Blau', 'leicht', '#1f6fd1'], ['Rot', 'mittelschwer', '#d62d20'],
    ['Schwarz', 'schwer', '#151515'], ['Schwarz', 'sehr schwer – nur für Könner', '#151515'], ['Skiroute', 'nicht präpariert und nicht gesichert – nur für Könner', '#f08a00'], ['Extrem', 'extrem steil – nur Experten', '#7b1fa2']];
  const PT_INFO = { d: 'Piste', c: 'Verbindung', o: 'Piste', p: 'Snowpark', s: 'Skitour', r: 'Rodelbahn', n: 'Langlauf-Loipe', h: 'Winterwanderweg', x: 'Sprungschanze' };
  const PT_COL = { s: '#11946a', r: '#8d5a2b', n: '#0f9fc0', h: '#c7341f' };
  const pisteCol = (p) => PT_COL[p.t] || (DF_INFO[p.df] || DF_INFO[0])[2];
  const liftName = (l) => l.n || (l.occ && l.t === 'chair_lift' ? l.occ + 'er-Sessellift' : LIFT_T[l.t] || 'Lift');
  const liftType = (l) => (l.occ && /chair_lift|gondola|cable_car|mixed_lift/.test(l.t) ? l.occ + (l.t === 'chair_lift' ? 'er-' : 'er-') : '') + (LIFT_T[l.t] || 'Lift');
  const lineLen = (c) => { let d = 0; for (let i = 1; i < c.length; i++) d += dist(c[i - 1], c[i]); return d; };
  const liftDir = new Map(), skiById = new Map();
  let skiOn = false, skiOrientBusy = false;
  const SKI_LAYERS = ['ski-area', 'ski-case', 'ski-piste', 'ski-route', 'ski-tour', 'ski-sled', 'ski-nordic', 'ski-hike', 'ski-lift-case', 'ski-lift', 'ski-lift-arrow', 'ski-hit',
    'ski-stn', 'ski-ref', 'ski-lift-name', 'ski-name', 'ski-areaname'];
  const SKI_HIDE = ['trail-case', 'trail', 'trail-alpine', 'ferrata', 'trail-warn', 'trail-ref', 'trail-hit', 'path-name', 'aerial-name', 'aerialway-dots'];
  const SKI_TINT = { bg: ['background-color', '#f4f6f7'], grass: ['fill-color', '#eef2f2'], farm: ['fill-color', '#f1f3f3'], wet: ['fill-color', '#e6efee'], rock: ['fill-color', '#e7e4e0'] };
  const skiOrig = {};
  function skiFeatures() {
    const lines = [], pts = [], seen = new Set();
    for (const j of osmTiles.values()) {
      if (!j || !j.ski) continue;
      for (const p of j.ski.p) {
        if (seen.has('p' + p.i)) continue; seen.add('p' + p.i);
        skiById.set('p' + p.i, p);
        const props = { k: 'p', i: p.i, t: p.t, df: p.df, n: p.n, r: p.r, ar: p.ar || 0 };
        const closed = p.c.length > 3 && p.c[0][0] === p.c[p.c.length - 1][0] && p.c[0][1] === p.c[p.c.length - 1][1];
        lines.push({ type: 'Feature', properties: props, geometry: p.ar && closed ? { type: 'Polygon', coordinates: [p.c] } : { type: 'LineString', coordinates: p.c } });
      }
      for (const l of j.ski.l) {
        if (seen.has('l' + l.i)) continue; seen.add('l' + l.i);
        skiById.set('l' + l.i, l);
        const c = liftDir.get(l.i) ? [...l.c].reverse() : l.c;
        lines.push({ type: 'Feature', properties: { k: 'l', i: l.i, t: l.t, n: liftName(l) }, geometry: { type: 'LineString', coordinates: c } });
        pts.push({ type: 'Feature', properties: { k: 'stn' }, geometry: { type: 'Point', coordinates: c[0] } });
        pts.push({ type: 'Feature', properties: { k: 'stn' }, geometry: { type: 'Point', coordinates: c[c.length - 1] } });
      }
      for (const a of j.ski.a) {
        if (seen.has('a' + a.n)) continue; seen.add('a' + a.n);
        pts.push({ type: 'Feature', properties: { k: 'a', n: a.n }, geometry: { type: 'Point', coordinates: [a.x, a.y] } });
      }
    }
    return { lines, pts };
  }
  function buildSki() {
    if (!map || !map.getSource('ski')) return;
    const f = skiFeatures();
    setSrc('ski', { type: 'FeatureCollection', features: f.lines });
    setSrc('skipts', { type: 'FeatureCollection', features: f.pts });
    orientLifts();
  }
  // Lifte laufen bergauf – die Richtung aus den Höhendaten sicher bestimmen (für die Pfeile)
  async function orientLifts() {
    if (skiOrientBusy) return; skiOrientBusy = true;
    let changed = false;
    try {
      for (const [k, l] of skiById) {
        if (k[0] !== 'l' || liftDir.has(l.i)) continue;
        const a = await elevAt(l.c[0][0], l.c[0][1]), b = await elevAt(l.c[l.c.length - 1][0], l.c[l.c.length - 1][1]);
        liftDir.set(l.i, a != null && b != null && a > b + 5);
        if (liftDir.get(l.i)) changed = true;
      }
    } finally { skiOrientBusy = false; }
    if (changed) { const f = skiFeatures(); setSrc('ski', { type: 'FeatureCollection', features: f.lines }); setSrc('skipts', { type: 'FeatureCollection', features: f.pts }); }
  }
  function setSki(on) {
    if (!map) return;
    skiOn = on; ls.set('bk-ski', on);
    const vis = (l, v) => { if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none'); };
    SKI_LAYERS.forEach((l) => vis(l, on));
    SKI_HIDE.forEach((l) => vis(l, !on));
    if (!satOn) for (const [l, [k, v]] of Object.entries(SKI_TINT)) {
      if (!map.getLayer(l)) continue;
      if (!(l in skiOrig)) skiOrig[l] = map.getPaintProperty(l, k);
      map.setPaintProperty(l, k, on ? v : skiOrig[l]);
    }
    $('bSki').classList.toggle('on', on);
    miniSync();
    $('skiLeg').classList.toggle('hide', !on);
    if (on) {
      buildSki();
      if (map.getZoom() < 11.5) toast('Ski-Modus an – zoom in ein Skigebiet. Tipp auf Lift oder Piste für Infos', 4000);
      else toast('Ski-Modus an – tipp auf Lift oder Piste für Infos');
    }
  }
  $('bSki').onclick = () => setSki(!skiOn);
  $('skiLeg').onclick = () => setSheet('sSki');

  async function skiStats(c) {
    // Länge, Höhenunterschied und Steilheit aus den Höhendaten (geht offline)
    const len = lineLen(c), step = Math.max(20, len / 160), samp = [];
    let acc = 0;
    samp.push([0, c[0]]);
    for (let i = 1; i < c.length; i++) {
      const d = dist(c[i - 1], c[i]); if (!d) continue;
      for (let s2 = step - (acc % step); s2 < d; s2 += step) { const t = s2 / d; samp.push([acc + s2, [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * t, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t]]); }
      acc += d;
    }
    samp.push([len, c[c.length - 1]]);
    const es = [];
    for (const [d, p] of samp) { const e = await elevAt(p[0], p[1]); if (e != null) es.push([d, e]); }
    if (es.length < 2) return { len };
    let max = -Infinity, min = Infinity, steep = 0;
    for (const [, e] of es) { max = Math.max(max, e); min = Math.min(min, e); }
    for (let i = 0; i < es.length; i++) {
      let j = i; while (j < es.length - 1 && es[j][0] - es[i][0] < 60) j++;
      const dd = es[j][0] - es[i][0]; if (dd >= 40) steep = Math.max(steep, Math.abs(es[j][1] - es[i][1]) / dd);
    }
    return { len, top: max, bottom: min, a: es[0][1], b: es[es.length - 1][1], avg: (max - min) / Math.max(1, len), steep };
  }
  const pct = (v) => Math.round(v * 100) + ' %';
  const deg = (v) => Math.round(Math.atan(v) * 57.3) + '°';
  async function liftPopup(l, ll) {
    const rows = [];
    rows.push(['Art', esc(liftType(l))]);
    if (l.cap) rows.push(['Leistung', fmtInt(+l.cap || 0) + ' Personen/h']);
    if (l.dur) rows.push(['Fahrzeit', esc(l.dur) + ' min']);
    const extra = [l.heat === 'yes' ? 'Sitzheizung' : '', l.bub === 'yes' ? 'Wetterschutzhaube' : ''].filter(Boolean);
    if (extra.length) rows.push(['Komfort', extra.join(', ')]);
    if (l.oh) rows.push(['Geöffnet', esc(l.oh.replace(/;/g, '; '))]);
    rows.push(['Länge', fmtDist(lineLen(l.c))]);
    const html = (more) => `<div class="tp"><b><i class="dotc" style="background:#161616"></i>${esc(liftName(l))}</b>${more ? `<small>${more}</small>` : ''}
      <table class="pt">${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</table></div><small class="src">Daten: OpenStreetMap – Betriebszeiten beim Skigebiet prüfen</small>`;
    showPopup(ll, html('Höhen werden gelesen …'));
    const p0 = popup;
    const a = await elevAt(l.c[0][0], l.c[0][1]), b = await elevAt(l.c[l.c.length - 1][0], l.c[l.c.length - 1][1]);
    if (popup !== p0) return;
    if (a != null && b != null) {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      rows.push(['Tal → Berg', `${fmtInt(lo)} m → ${fmtInt(hi)} m`]);
      rows.push(['Höhe', `+${fmtInt(hi - lo)} m`]);
    }
    p0.setHTML(html(''));
  }
  async function pistePopup(p, ll) {
    const di = DF_INFO[p.df] || DF_INFO[0];
    const kind = PT_INFO[p.t] || 'Piste';
    const isDown = 'dcop'.includes(p.t);
    const head = isDown ? (p.df ? `${kind} · ${di[0]}` : kind) : kind;
    const name = [p.r ? (isDown ? 'Nr. ' + p.r : p.r) : '', p.n].filter(Boolean).join(' · ');
    const lines = [];
    if (name) lines.push(esc(name));
    if (isDown && p.df) lines.push(esc(di[1][0].toUpperCase() + di[1].slice(1)));
    if (p.t === 'r') lines.push('Rodel vorher ausleihen, abends oft beleuchtet – Hütte fragen.');
    if (p.t === 's') lines.push('Skitour: nicht gesichert – Lawinenlage prüfen, LVS-Ausrüstung mitnehmen.');
    if (p.g) lines.push('Präpariert: ' + esc({ classic: 'klassisch (Loipe)', skating: 'Skating', 'classic+skating': 'klassisch und Skating', mogul: 'Buckelpiste', backcountry: 'nicht präpariert', scooter: 'Motorschlitten-Spur' }[p.g] || p.g));
    const col = pisteCol(p);
    const html = (rows) => `<div class="tp"><b><i class="dotc" style="background:${col}"></i>${esc(head)}</b>${lines.map((l) => `<small>${l}</small>`).join('')}
      ${rows.length ? `<table class="pt">${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</table>` : ''}</div><small class="src">Daten: OpenStreetMap – Sperrungen vor Ort beachten</small>`;
    showPopup(ll, html([['Länge', fmtDist(lineLen(p.c))], ['', 'Höhen werden gelesen …']]));
    const p0 = popup, st = await skiStats(p.c);
    if (popup !== p0) return;
    const rows = [['Länge', fmtDist(st.len)]];
    if (st.top != null) {
      rows.push(['Höhe', `${fmtInt(st.top)} m → ${fmtInt(st.bottom)} m (${fmtInt(st.top - st.bottom)} Hm)`]);
      if (isDown || p.t === 'r' || p.t === 's') rows.push(['Gefälle', `Ø ${pct(st.avg)} · steilste Stelle ca. ${pct(st.steep)} (${deg(st.steep)})`]);
    }
    p0.setHTML(html(rows));
  }

  // Liste aller Lifte & Pisten im Kartenausschnitt
  function renderSkiList() {
    if (!map) return;
    const b = map.getBounds(), inB = (c) => c.some((p) => b.contains(p));
    const lifts = [], groups = new Map(), extras = new Map(), km = [0, 0, 0, 0, 0, 0, 0, 0];
    const areas = [];
    const seen = new Set();
    for (const j of osmTiles.values()) {
      if (!j || !j.ski) continue;
      for (const l of j.ski.l) { if (seen.has('l' + l.i) || !inB(l.c)) continue; seen.add('l' + l.i); lifts.push(l); }
      for (const p of j.ski.p) {
        if (seen.has('p' + p.i) || p.ar || !inB(p.c)) continue; seen.add('p' + p.i);
        const len = lineLen(p.c);
        if ('dco'.includes(p.t)) {
          km[p.df] += len;
          const key = (p.r || '') + '|' + (p.n || '') + '|' + p.df;
          if (!p.r && !p.n) continue;
          const g = groups.get(key) || { r: p.r, n: p.n, df: p.df, len: 0, c: [], t: p.t };
          g.len += len; g.c.push(...p.c); groups.set(key, g);
        } else if ('rsn'.includes(p.t)) {
          const key = p.t + '|' + (p.n || p.r || '');
          const g = extras.get(key) || { r: p.r, n: p.n || p.r || PT_INFO[p.t], t: p.t, df: p.df, len: 0, c: [] };
          g.len += len; g.c.push(...p.c); extras.set(key, g);
        }
      }
      for (const a of j.ski.a) if (b.contains([a.x, a.y]) && !areas.includes(a.n)) areas.push(a.n);
    }
    const total = km.reduce((a, c) => a + c, 0);
    const box = $('skiBox');
    if (!lifts.length && !total && !extras.size) {
      box.innerHTML = `<div class="empty">${osmBusy ? 'Daten werden geladen …' : map.getZoom() < 11.5 ? 'Zoom näher an ein Skigebiet heran.' : 'Hier sind keine Pisten oder Lifte eingetragen.'}</div>`;
      $('skiTitle').textContent = 'Skigebiet'; return;
    }
    $('skiTitle').textContent = areas.length ? areas.slice(0, 2).join(' · ') : 'Skigebiet';
    const bar = [2, 3, 4, 5, 6, 1, 0, 7].filter((d) => km[d] > 50).map((d) => `<i style="flex:${km[d].toFixed(0)};background:${DF_INFO[d][2]}"></i>`).join('');
    const kmTxt = [2, 3, 4, 6].filter((d) => km[d] > 50).map((d) => `<span><i class="dotc" style="background:${DF_INFO[d][2]}"></i>${(km[d] / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} km</span>`).join('');
    lifts.sort((a, c) => (liftName(a) > liftName(c) ? 1 : -1));
    const gl = [...groups.values()].sort((a, c) => (parseInt(a.r, 10) || 999) - (parseInt(c.r, 10) || 999) || (a.n > c.n ? 1 : -1));
    const ex = [...extras.values()].sort((a, c) => a.t.localeCompare(c.t) || (a.n > c.n ? 1 : -1));
    const item = (key, dot, title, sub) => `<button class="item sk" data-fit="${key}"><span class="dotc" style="background:${dot};width:12px;height:12px"></span><div class="t"><b>${title}</b><span>${sub}</span></div></button>`;
    skiListData = new Map();
    let k = 0; const reg = (c, open) => { skiListData.set(String(++k), { c, open }); return k; };
    box.innerHTML = `<div class="skisum"><b>${lifts.length} Lift${lifts.length === 1 ? '' : 'e'}</b> · <b>${(total / 1000).toLocaleString('de-DE', { maximumFractionDigits: 0 })} km</b> Pisten im Ausschnitt</div>
      ${bar ? `<div class="skibar">${bar}</div><div class="skikm">${kmTxt}</div>` : ''}
      <button class="btn p full" id="bSkiPlan" style="margin:10px 0 4px">Ski-Route planen</button>
      ${lifts.length ? `<div class="lbl">Lifte</div><div class="list">${lifts.map((l) => item(reg(l.c, { l }), '#161616', esc(liftName(l)), esc([l.n ? liftType(l) : '', l.cap ? fmtInt(+l.cap) + '/h' : '', fmtDist(lineLen(l.c))].filter(Boolean).join(' · ')))).join('')}</div>` : ''}
      ${gl.length ? `<div class="lbl">Pisten</div><div class="list">${gl.map((g) => item(reg(g.c, null), DF_INFO[g.df][2], esc([g.r, g.n].filter(Boolean).join(' · ')), esc(`${DF_INFO[g.df][0]} · ${fmtDist(g.len)}`))).join('')}</div>` : ''}
      ${ex.length ? `<div class="lbl">Rodeln, Skitouren & Langlauf</div><div class="list">${ex.map((g) => item(reg(g.c, null), PT_COL[g.t], esc(g.n), esc(`${PT_INFO[g.t]} · ${fmtDist(g.len)}`))).join('')}</div>` : ''}`;
    box.querySelectorAll('[data-fit]').forEach((el) => el.onclick = () => {
      const d = skiListData.get(el.dataset.fit); if (!d) return;
      let w = 180, s2 = 90, e = -180, n = -90;
      for (const p of d.c) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s2 = Math.min(s2, p[1]); n = Math.max(n, p[1]); }
      setSheet(null);
      map.fitBounds([[w, s2], [e, n]], { padding: { top: 120, bottom: 140, left: 50, right: 80 }, maxZoom: 15.5, duration: 800 });
      if (d.open && d.open.l) map.once('moveend', () => liftPopup(d.open.l, d.open.l.c[Math.floor(d.open.l.c.length / 2)]));
    });
    const bp = $('bSkiPlan'); if (bp) bp.onclick = () => { setSheet(null); planOpen({ prof: 'ski' }); };
  }
  let skiListData = new Map();

  // ---------- Routenplaner (folgt echten Wegen, geht offline mit gespeicherten Gebieten) ----------
  const PROF = {
    hike: { id: 'hike', n: 'Wandern', maxS: 1, fer: false },
    mount: { id: 'mount', n: 'Bergwandern', maxS: 3, fer: false },
    alpine: { id: 'alpine', n: 'Alpin', maxS: 6, fer: true },
    ski: { id: 'ski', n: 'Ski', ski: true },
  };
  const NET_M = [1, 1, 1, 1.15, 1.05, 1.1, 1.05, 1.05, 1.1, 1.15, 1.12, 1.2, 1.35, 1.7, 2.4];
  const SAC_M = [1.08, 1, 1, 1.06, 1.18, 1.35, 1.6];
  const SKI_SP = [7, 5, 6.5, 8, 7, 6, 5, 4];
  const LIFT_DOWN_OK = ['cable_car', 'gondola', 'funicular', 'mixed_lift'];

  // Höhendaten synchron lesen (vorher geladen)
  const demSync = new Map();
  async function demPreload(b) {
    const z = DMAX, r = tileRange(b, z), jobs = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) { const k = z + '/' + x + '/' + y; if (!demSync.get(k)) jobs.push([x, y, k]); }
    if (demSync.size > 160) for (const k of [...demSync.keys()].slice(0, 60)) demSync.delete(k);
    let i = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (i < jobs.length) { const [x, y, k] = jobs[i++]; try { demSync.set(k, await demSource.getDemTile(z, x, y)); } catch (e) { demSync.set(k, null); } }
    }));
  }
  function elevSync(lng, lat) {
    const z = DMAX, fx = lon2fx(lng, z), fy = lat2fy(lat, z), x = Math.floor(fx), y = Math.floor(fy);
    const t = demSync.get(z + '/' + x + '/' + y); if (!t) return null;
    const w = t.width, h = t.height;
    const px = Math.min(w - 1.001, Math.max(0, (fx - x) * w - 0.5)), py = Math.min(h - 1.001, Math.max(0, (fy - y) * h - 0.5));
    const x0 = Math.floor(px), y0 = Math.floor(py), dx = px - x0, dy = py - y0, g = (xx, yy) => t.data[yy * w + xx];
    const v = g(x0, y0) * (1 - dx) * (1 - dy) + g(x0 + 1, y0) * dx * (1 - dy) + g(x0, y0 + 1) * (1 - dx) * dy + g(x0 + 1, y0 + 1) * dx * dy;
    return isFinite(v) && v > -500 ? v : null;
  }

  // Wegenetz als Graph
  let G = null;
  function buildGraph(tiles) {
    const vid = new Map(), vx = [], vy = [], ve = [], adj = [], ea = [], eb = [], el = [], ew = [], W = [];
    const seen = new Set();
    const V = (c) => {
      const k = Math.round(c[0] * 1e5) * 1e8 + Math.round(c[1] * 1e5);
      let i = vid.get(k);
      if (i === undefined) { i = vx.length; vid.set(k, i); vx.push(c[0]); vy.push(c[1]); const e = elevSync(c[0], c[1]); ve.push(e == null ? NaN : e); adj.push([]); }
      return i;
    };
    const addWay = (c, w) => {
      const wi = W.length; W.push(w);
      let prev = V(c[0]), len = 0; w.v0 = prev;
      for (let k = 1; k < c.length; k++) {
        const cur = V(c[k]); if (cur === prev) continue;
        const d = dist(c[k - 1], c[k]);
        ea.push(prev); eb.push(cur); el.push(d); ew.push(wi); adj[prev].push(ea.length - 1); adj[cur].push(ea.length - 1);
        prev = cur; len += d;
      }
      w.v1 = prev; w.len = len;
      return w;
    };
    const skiEnds = [];
    for (const j of tiles) {
      for (const w of j.ways) { const id = 'w' + w.i + ':' + w.c[0]; if (seen.has(id) || w.nf) continue; seen.add(id); addWay(w.c, { k: 'p', s: w.s, f: !!w.f, v: w.v, n: w.n, r: w.r }); }
      for (const w of j.net || []) { if (seen.has('n' + w.i)) continue; seen.add('n' + w.i); addWay(w.c, { k: 'n', h: w.h, n: w.n || '' }); }
      if (!j.ski) continue;
      for (const p of j.ski.p) {
        if (p.ar || !'dco'.includes(p.t) || seen.has('s' + p.i)) continue; seen.add('s' + p.i);
        const w = addWay(p.c, { k: 's', t: p.t, df: p.df, n: p.n, r: p.r });
        const a = ve[w.v0], b = ve[w.v1];
        w.dn = !isFinite(a) || !isFinite(b) ? 1 : a - b > 12 ? 1 : b - a > 12 ? -1 : 0;
        skiEnds.push([w.v0, w, 45], [w.v1, w, 45]);
      }
      for (const l of j.ski.l) {
        if (seen.has('l' + l.i) || l.t === 'zip_line') continue; seen.add('l' + l.i);
        const w = addWay(l.c, { k: 'l', t: l.t, dur: parseFloat(l.dur) || 0, n: liftName(l) });
        const a = ve[w.v0], b = ve[w.v1];
        w.up = isFinite(a) && isFinite(b) && a > b + 5 ? -1 : 1;
        skiEnds.push([w.v0, w, 90], [w.v1, w, 90]);
      }
    }
    // Pisten und Liftstationen sind in OSM oft nicht verbunden → kurze Verbindungen ergänzen
    if (skiEnds.length) {
      const cell = 0.0012, grid = new Map();
      for (let e = 0; e < ea.length; e++) {
        const w = W[ew[e]]; if (w.k !== 's' && w.k !== 'l') continue;
        for (const v of [ea[e], eb[e]]) { const gk = Math.floor(vx[v] / cell) + ',' + Math.floor(vy[v] / cell); const a = grid.get(gk) || grid.set(gk, []).get(gk); a.push([v, w]); }
      }
      const xw = { k: 'x' };
      const conW = W.length; W.push(xw);
      const done = new Set();
      for (const [v, w, R] of skiEnds) {
        const gx = Math.floor(vx[v] / cell), gy = Math.floor(vy[v] / cell), best = new Map();
        for (let a = -1; a <= 1; a++) for (let b2 = -1; b2 <= 1; b2++) for (const [u, w2] of grid.get((gx + a) + ',' + (gy + b2)) || []) {
          if (w2 === w || u === v) continue;
          const d = dist([vx[v], vy[v]], [vx[u], vy[u]]); if (d > R) continue;
          const cur = best.get(w2); if (!cur || d < cur[1]) best.set(w2, [u, d]);
        }
        for (const [u, d] of [...best.values()].sort((p, q) => p[1] - q[1]).slice(0, 4)) {
          const key = Math.min(u, v) + '-' + Math.max(u, v); if (done.has(key)) continue; done.add(key);
          ea.push(v); eb.push(u); el.push(d); ew.push(conW); adj[v].push(ea.length - 1); adj[u].push(ea.length - 1);
        }
      }
    }
    // Raster der Kanten zum Einrasten
    const cell = 0.002, grid = new Map();
    for (let e = 0; e < ea.length; e++) {
      const x0 = Math.floor(Math.min(vx[ea[e]], vx[eb[e]]) / cell), x1 = Math.floor(Math.max(vx[ea[e]], vx[eb[e]]) / cell);
      const y0 = Math.floor(Math.min(vy[ea[e]], vy[eb[e]]) / cell), y1 = Math.floor(Math.max(vy[ea[e]], vy[eb[e]]) / cell);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) continue;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x + ',' + y; (grid.get(k) || grid.set(k, []).get(k)).push(e); }
    }
    return { vx, vy, ve, adj, ea, eb, el, ew, W, grid, cell, keys: null };
  }
  function edgeCost(e, fwd, P) {
    const w = G.W[G.ew[e]], len = G.el[e];
    const a = fwd ? G.ea[e] : G.eb[e], b = fwd ? G.eb[e] : G.ea[e];
    let dh = G.ve[b] - G.ve[a]; if (!isFinite(dh)) dh = 0;
    if (P.ski) {
      if (w.k === 'l') {
        const up = (w.up >= 0) === fwd, share = w.len ? len / w.len : 1;
        const ride = (w.dur ? w.dur / 60 : w.len / (LIFT_SP[w.t] || 3) / 3600) * share + 2 / 60 * share;
        if (up) return ride;
        return LIFT_DOWN_OK.includes(w.t) ? ride * 1.3 : Infinity;
      }
      if (w.k === 's') {
        if (w.df === 6 || w.df === 7 ? P.maxD < 6 : w.df > P.maxD) return Infinity;
        if (w.dn !== 0 && (w.dn > 0) !== fwd) return Infinity;
        if (w.dn === 0 && dh > 1) return len / 0.9 / 3600;
        return len / SKI_SP[w.df] / 3600 * (w.df === 0 ? 1.15 : 1);
      }
      if (w.k === 'x') return len / 1.1 / 3600 + 0.4 / 60;
      return Infinity;
    }
    let m;
    if (w.k === 'p') {
      if (w.s > P.maxS || (w.f && !P.fer)) return Infinity;
      m = w.f ? 1.9 : SAC_M[w.s];
      if (w.s === 0 && P.id === 'hike') m = 1.25;
      if (w.v >= 2) m *= P.id === 'alpine' ? 1.1 : 1.45;
    } else if (w.k === 'n') m = NET_M[w.h] || 1.3;
    else return Infinity;
    return (len / 4000 + Math.max(0, dh) / 400 + Math.max(0, -dh) / 900) * m;
  }
  function snap(lng, lat, P, maxM) {
    const cell = G.cell, gx = Math.floor(lng / cell), gy = Math.floor(lat / cell);
    let best = null;
    for (let r = 0; r <= 3 && !best; r++) {
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
        if (Math.max(Math.abs(a), Math.abs(b)) !== r) continue;
        for (const e of G.grid.get((gx + a) + ',' + (gy + b)) || []) {
          if (!isFinite(edgeCost(e, true, P)) && !isFinite(edgeCost(e, false, P))) continue;
          const A = [G.vx[G.ea[e]], G.vy[G.ea[e]]], B = [G.vx[G.eb[e]], G.vy[G.eb[e]]];
          const kx = Math.cos(lat * Math.PI / 180) * 111320, ky = 110540;
          const ax = (A[0] - lng) * kx, ay = (A[1] - lat) * ky, bx = (B[0] - lng) * kx, by = (B[1] - lat) * ky;
          const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
          let t = l2 ? -(ax * dx + ay * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(ax + t * dx, ay + t * dy);
          if (d <= maxM && (!best || d < best.d)) best = { e, t, d, p: [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t] };
        }
      }
    }
    return best;
  }
  function astar(sA, sB, P) {
    const n = G.vx.length, g = new Float64Array(n).fill(Infinity), prevE = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
    const tx = sB.p[0], ty = sB.p[1], kx = Math.cos(ty * Math.PI / 180) * 111320, ky = 110540;
    const H = (v) => Math.hypot((G.vx[v] - tx) * kx, (G.vy[v] - ty) * ky) / (P.ski ? 12 * 3600 : 4000);
    const heap = []; // [f, v]
    const push = (f, v) => { heap.push([f, v]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    // Start: vom Einrastpunkt zu beiden Enden der Kante
    const e0 = sA.e, a0 = G.ea[e0], b0 = G.eb[e0];
    const cBack = edgeCost(e0, false, P) * sA.t, cFwd = edgeCost(e0, true, P) * (1 - sA.t);
    if (isFinite(cBack)) { g[a0] = cBack; push(cBack + H(a0), a0); }
    if (isFinite(cFwd) && cFwd < g[b0]) { g[b0] = cFwd; push(cFwd + H(b0), b0); }
    // Ziel: über eines der Enden der Zielkante
    const e1 = sB.e, a1 = G.ea[e1], b1 = G.eb[e1];
    const goal = new Map();
    const ga = edgeCost(e1, true, P) * sB.t, gb = edgeCost(e1, false, P) * (1 - sB.t);
    if (isFinite(ga)) goal.set(a1, ga);
    if (isFinite(gb)) goal.set(b1, Math.min(goal.has(b1) ? goal.get(b1) : Infinity, gb));
    let best = Infinity, bestV = -1, direct = null;
    if (e0 === e1) {
      const fwd = sB.t >= sA.t, c = edgeCost(e0, fwd, P) * Math.abs(sB.t - sA.t);
      if (isFinite(c)) { best = c; direct = true; }
    }
    let it = 0;
    while (heap.length) {
      const [f, v] = pop();
      if (f >= best) break;
      if (closed[v]) continue; closed[v] = 1;
      if (++it > 600000) break;
      if (goal.has(v)) { const tot = g[v] + goal.get(v); if (tot < best) { best = tot; bestV = v; direct = false; } }
      for (const e of G.adj[v]) {
        const fwd = G.ea[e] === v, u = fwd ? G.eb[e] : G.ea[e];
        if (closed[u]) continue;
        const c = edgeCost(e, fwd, P); if (!isFinite(c)) continue;
        const ng = g[v] + c;
        if (ng < g[u]) { g[u] = ng; prevE[u] = e; push(ng + H(u), u); }
      }
    }
    if (!isFinite(best)) return null;
    if (direct) return { cost: best, verts: [], edges: [], e0, e1 };
    const verts = [], edges = [];
    let v = bestV;
    for (;;) {
      verts.push(v);
      const e = prevE[v]; if (e < 0 || verts.length > 300000) break;
      edges.push(e); v = G.ea[e] === v ? G.eb[e] : G.ea[e];
    }
    verts.reverse(); edges.reverse();
    return { cost: best, verts, edges, e0, e1 };
  }

  async function ensureGraph(b) {
    const r = tileRange(b, OZ), keys = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) keys.push(x + '/' + y);
    if (keys.length > 16) return 'far';
    if (G && keys.every((k) => G.keys.has(k))) return 'ok';
    let all = keys;
    if (G) { const u = new Set([...G.keys, ...keys]); if (u.size <= 12) all = [...u]; }
    const tiles = [];
    let missing = 0;
    await Promise.all(all.map(async (k) => {
      const [x, y] = k.split('/').map(Number);
      let j = osmTiles.get(k);
      if (!j || j.v !== OSM_V || j.net === undefined) j = await getOsmTile(x, y, { net: true });
      if (j) { tiles.push(j); if (!osmTiles.get(k)) { osmTiles.set(k, j); rebuildTrails(); } } else missing++;
    }));
    let w = 180, s2 = 90, e = -180, n = -90;
    for (const k of all) { const [x, y] = k.split('/').map(Number), bb = tileBbox(x, y, OZ); w = Math.min(w, bb[0]); s2 = Math.min(s2, bb[1]); e = Math.max(e, bb[2]); n = Math.max(n, bb[3]); }
    await demPreload([w, s2, e, n]);
    G = buildGraph(tiles); G.keys = new Set(all); G.missing = missing;
    return missing ? 'part' : 'ok';
  }
  function straight(a, b) {
    const d = dist(a, b), n = Math.max(1, Math.ceil(d / 40)), out = [];
    for (let i = 0; i <= n; i++) { const t = i / n, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, e = elevSync(x, y); out.push([+x.toFixed(6), +y.toFixed(6), e == null ? null : Math.round(e)]); }
    return out;
  }
  const PART_COL = (w) => w.k === 'l' ? '#161616' : w.k === 's' ? (DF_INFO[w.df] || DF_INFO[0])[2] : w.k === 'x' ? '#5f6f7e' : null;
  async function routeLeg(A, B, P, line) {
    const a = [A.lng, A.lat], b = [B.lng, B.lat], span = dist(a, b);
    const m = Math.max(1500, span * 0.35), dLat = m / 111320, dLng = m / (111320 * Math.cos(A.lat * Math.PI / 180));
    const bb = [Math.min(a[0], b[0]) - dLng, Math.min(a[1], b[1]) - dLat, Math.max(a[0], b[0]) + dLng, Math.max(a[1], b[1]) + dLat];
    const out = { pts: [], parts: [], info: { maxS: 0, fer: false, lifts: 0, maxDf: 0, line: !!line, fail: false, hm: 0 } };
    const add = (pts, mode, col) => {
      if (pts.length < 2) return;
      const i0 = Math.max(0, out.pts.length - 1);
      if (out.pts.length) pts = pts.slice(1);
      out.pts.push(...pts);
      const last = out.parts[out.parts.length - 1];
      if (last && last.m === mode && last.col === col) last.i1 = out.pts.length - 1; else out.parts.push({ i0, i1: out.pts.length - 1, m: mode, col });
    };
    if (line) { await demPreload(bb); add(straight(a, b), 'l', null); return out; }
    const st = await ensureGraph(bb);
    if (st === 'far') { out.info.fail = 'far'; await demPreload([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]); add(straight(a, b), 'l', null); return out; }
    const sA = snap(a[0], a[1], P, 600), sB = snap(b[0], b[1], P, 600);
    const r = sA && sB ? astar(sA, sB, P) : null;
    if (!r) { out.info.fail = G.missing ? 'data' : 'noway'; add(straight(a, b), 'l', null); return out; }
    if (sA.d > 12) add(straight(a, sA.p), 'l', null);
    // Strecke entlang der Wege
    const pt = (v) => [+G.vx[v].toFixed(6), +G.vy[v].toFixed(6), isFinite(G.ve[v]) ? Math.round(G.ve[v]) : null];
    const sp = (p) => { const e = elevSync(p[0], p[1]); return [+p[0].toFixed(6), +p[1].toFixed(6), e == null ? null : Math.round(e)]; };
    const seq = [[sp(sA.p), null]];
    if (r.verts.length) {
      seq.push([pt(r.verts[0]), r.e0]);
      for (let k = 1; k < r.verts.length; k++) seq.push([pt(r.verts[k]), r.edges[k - 1]]);
      seq.push([sp(sB.p), r.e1]);
    } else seq.push([sp(sB.p), r.e0]);
    let cur = [seq[0][0]], curCol;
    const lifts = new Set();
    for (let i = 1; i < seq.length; i++) {
      const [p, e] = seq[i], w = G.W[G.ew[e]], col = PART_COL(w);
      if (w.k === 'p') { out.info.maxS = Math.max(out.info.maxS, w.s); if (w.f) out.info.fer = true; }
      if (w.k === 's') out.info.maxDf = Math.max(out.info.maxDf, w.df === 6 || w.df === 7 ? w.df : Math.min(w.df, 5));
      if (w.k === 'l') lifts.add(w);
      if (i > 1 && col !== curCol) { add(cur, 'w', curCol); cur = [cur[cur.length - 1]]; }
      curCol = col; cur.push(p);
    }
    add(cur, 'w', curCol);
    out.info.lifts = lifts.size;
    out.info.hours = r.cost;
    if (sB.d > 12) add(straight(sB.p, b), 'l', null);
    return out;
  }

  // Planer: Zustand & Bedienung
  const plan = { on: false, wps: [], prof: 'mount', maxD: 3, legs: [], editId: null, busy: 0, markers: [], mids: [] };
  const legCache = new Map();
  const legKey = (a, b, P, line) => `${a.lng.toFixed(6)},${a.lat.toFixed(6)}|${b.lng.toFixed(6)},${b.lat.toFixed(6)}|${P.id}${P.ski ? P.maxD : ''}|${line ? 1 : 0}`;
  const curProf = () => ({ ...PROF[plan.prof], maxD: plan.maxD });
  function planSaveDraft() { ls.set('bk-plan', { wps: plan.wps, prof: plan.prof, maxD: plan.maxD, editId: plan.editId }); }
  function planOpen(o = {}) {
    if (!map) return;
    if (nav) { toast('Beende erst die laufende Tour'); return; }
    if (ar.open) arClose();
    setSheet(null);
    const d = ls.get('bk-plan', null);
    plan.on = true; document.body.classList.add('plan-on');
    plan.wps = o.wps || (d && !o.fresh ? d.wps : []) || [];
    plan.prof = o.prof || (d && d.prof) || (skiOn ? 'ski' : 'mount');
    plan.maxD = o.maxD || (d && d.maxD) || 3;
    plan.editId = o.editId || (o.wps ? null : d && d.editId) || null;
    if (o.prof === 'ski' && !skiOn) setSki(true);
    if (activeTour && plan.editId === activeTour.id) { setSrc('track', EMPTY); setSrc('trackpts', EMPTY); }
    $('planTop').classList.remove('hide'); $('planBox').classList.remove('hide');
    $('profile').classList.add('hide'); document.body.classList.remove('prof');
    if (popup) popup.remove();
    plan.fit = plan.wps.length > 1;
    planUi(); planRoute(true);
    if (plan.wps.length > 1) planFit();
  }
  function planClose() {
    plan.on = false; document.body.classList.remove('plan-on');
    $('planTop').classList.add('hide'); $('planBox').classList.add('hide'); $('planNameRow').classList.add('hide'); $('planBtns').classList.remove('hide');
    plan.markers.forEach((m) => m.remove()); plan.mids.forEach((m) => m.remove()); plan.markers = []; plan.mids = [];
    setSrc('plan', EMPTY);
    if (planMenu) { planMenu.remove(); planMenu = null; }
    if (activeTour) showTour(activeTour, false); else $('profile').classList.add('hide');
  }
  function planFit() {
    const pts = plan.legs.flatMap((l) => (l ? l.pts : [])), use = pts.length ? pts : plan.wps.map((w) => [w.lng, w.lat]);
    if (!use.length) return;
    let w = 180, s2 = 90, e = -180, n = -90;
    for (const p of use) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s2 = Math.min(s2, p[1]); n = Math.max(n, p[1]); }
    map.fitBounds([[w, s2], [e, n]], { padding: { top: plan.prof === 'ski' ? 200 : 160, bottom: 330, left: 50, right: 80 }, maxZoom: 15.5, duration: 700 });
  }
  function planUi() {
    document.querySelectorAll('#planSeg button').forEach((b) => b.classList.toggle('on', b.dataset.p === plan.prof));
    document.querySelectorAll('#planSki button').forEach((b) => b.classList.toggle('on', +b.dataset.d === plan.maxD));
    $('planSki').classList.toggle('hide', plan.prof !== 'ski');
    $('planUndo').disabled = !planHist.length;
  }
  const planHist = [];
  function planPush() { planHist.push(JSON.stringify(plan.wps)); if (planHist.length > 40) planHist.shift(); $('planUndo').disabled = false; }
  function planTap(ll) {
    if (planMenu) { planMenu.remove(); planMenu = null; return; }
    planPush();
    plan.wps.push({ lng: +ll.lng.toFixed(6), lat: +ll.lat.toFixed(6) });
    planRoute();
  }
  function wpEl(i, n) {
    const el = document.createElement('div');
    el.className = 'wp' + (i === 0 ? ' s' : i === n - 1 && n > 1 ? ' e' : '');
    el.textContent = i === 0 ? 'S' : i === n - 1 && n > 1 ? 'Z' : String(i);
    return el;
  }
  let planMenu = null, dragT = 0;
  function planMarkers() {
    plan.markers.forEach((m) => m.remove()); plan.mids.forEach((m) => m.remove()); plan.markers = []; plan.mids = [];
    const n = plan.wps.length;
    plan.wps.forEach((w, i) => {
      const el = wpEl(i, n);
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([w.lng, w.lat]).addTo(map);
      mk.on('dragstart', () => { dragT = Date.now(); planPush(); });
      mk.on('drag', () => { dragT = Date.now(); planPreview(i, mk.getLngLat()); });
      mk.on('dragend', () => { dragT = Date.now(); const p = mk.getLngLat(); plan.wps[i] = { ...plan.wps[i], lng: +p.lng.toFixed(6), lat: +p.lat.toFixed(6) }; planRoute(); });
      el.addEventListener('click', (ev) => { ev.stopPropagation(); if (Date.now() - dragT < 350) return; wpMenu(i); });
      plan.markers.push(mk);
    });
    // Ziehpunkte in der Mitte jeder Etappe: ziehen fügt einen Zwischenpunkt ein
    plan.legs.forEach((leg, i) => {
      if (!leg || leg.pts.length < 2) return;
      const cum = [0]; for (let k = 1; k < leg.pts.length; k++) cum.push(cum[k - 1] + dist(leg.pts[k - 1], leg.pts[k]));
      const half = cum[cum.length - 1] / 2; let k = 0; while (k < cum.length - 1 && cum[k + 1] < half) k++;
      const p = leg.pts[k];
      if (cum[cum.length - 1] < 150) return;
      const el = document.createElement('div'); el.className = 'wpm';
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([p[0], p[1]]).addTo(map);
      mk.on('dragstart', () => { dragT = Date.now(); planPush(); });
      mk.on('drag', () => { dragT = Date.now(); planPreview(-1, mk.getLngLat(), i); });
      mk.on('dragend', () => { dragT = Date.now(); const q = mk.getLngLat(); plan.wps.splice(i + 1, 0, { lng: +q.lng.toFixed(6), lat: +q.lat.toFixed(6), line: plan.wps[i].line }); planRoute(); });
      el.addEventListener('click', (ev) => { ev.stopPropagation(); if (Date.now() - dragT < 350) return; toast('Zieh den Punkt, um die Route zu verschieben'); });
      plan.mids.push(mk);
    });
  }
  function planPreview(i, ll, mid) {
    // beim Ziehen: gerade Hilfslinien zu den Nachbarn
    const f = [];
    const line = (a, b) => f.push({ type: 'Feature', properties: { m: 'l', col: '#2f86d6' }, geometry: { type: 'LineString', coordinates: [[a.lng, a.lat], [b.lng, b.lat]] } });
    if (mid != null) { line(plan.wps[mid], ll); line(ll, plan.wps[mid + 1]); }
    else { if (i > 0) line(plan.wps[i - 1], ll); if (i < plan.wps.length - 1) line(ll, plan.wps[i + 1]); }
    const keep = planFeatures().filter((x, k) => {
      const li = x.properties.leg;
      return mid != null ? li !== mid : li !== i && li !== i - 1;
    });
    setSrc('plan', { type: 'FeatureCollection', features: [...keep, ...f] });
  }
  function wpMenu(i) {
    if (planMenu) planMenu.remove();
    const w = plan.wps[i], last = i === plan.wps.length - 1;
    const html = `<div class="wpmenu"><b>${i === 0 ? 'Start' : last ? 'Ziel' : 'Punkt ' + i}</b>
      ${!last ? `<button class="btn sm" data-a="line">${w.line ? 'Ab hier Wegen folgen' : 'Ab hier gerade Linie'}</button>` : ''}
      <button class="btn sm" data-a="del">Punkt löschen</button></div>`;
    planMenu = new maplibregl.Popup({ closeButton: false, offset: 18, maxWidth: '230px' }).setLngLat([w.lng, w.lat]).setHTML(html).addTo(map);
    planMenu.getElement().querySelectorAll('[data-a]').forEach((b) => b.onclick = (ev) => {
      ev.stopPropagation();
      planPush();
      if (b.dataset.a === 'del') plan.wps.splice(i, 1); else plan.wps[i].line = !w.line;
      planMenu.remove(); planMenu = null; planRoute();
    });
  }
  function planFeatures() {
    const f = [];
    plan.legs.forEach((leg, li) => {
      if (!leg) return;
      for (const p of leg.parts) {
        const c = leg.pts.slice(p.i0, p.i1 + 1).map((q) => [q[0], q[1]]);
        if (c.length > 1) f.push({ type: 'Feature', properties: { m: p.m, col: p.col || (leg.info.fail ? '#d6301f' : null), leg: li }, geometry: { type: 'LineString', coordinates: c } });
      }
    });
    return f;
  }
  let planSeq = 0;
  async function planRoute(quiet) {
    const seq = ++planSeq, P = curProf(), wps = plan.wps;
    planSaveDraft(); planUi();
    const legs = [];
    let pending = false;
    for (let i = 0; i < wps.length - 1; i++) {
      const k = legKey(wps[i], wps[i + 1], P, wps[i].line);
      legs.push(legCache.get(k) || null);
      if (!legCache.has(k)) pending = true;
    }
    plan.legs = legs; planMarkers(); setSrc('plan', { type: 'FeatureCollection', features: planFeatures() }); planStats();
    if (!pending) return;
    $('planStat').textContent = 'Route wird berechnet …';
    const fails = new Set();
    for (let i = 0; i < wps.length - 1; i++) {
      if (seq !== planSeq) return;
      const k = legKey(wps[i], wps[i + 1], P, wps[i].line);
      if (!legCache.has(k)) {
        let leg;
        try { leg = await routeLeg(wps[i], wps[i + 1], P, wps[i].line); } catch (e) { console.warn(e); leg = null; }
        if (!leg) continue;
        if (!leg.info.fail) { legCache.set(k, leg); if (legCache.size > 120) legCache.delete(legCache.keys().next().value); }
        else fails.add(leg.info.fail);
        if (seq !== planSeq) return;
        plan.legs[i] = leg;
        setSrc('plan', { type: 'FeatureCollection', features: planFeatures() });
      }
    }
    if (seq !== planSeq) return;
    planMarkers(); planStats();
    if (plan.fit) { plan.fit = false; planFit(); }
    if (!quiet && fails.size) {
      toast(fails.has('far') ? 'Abstand zu groß – setz Zwischenpunkte. Bis dahin gerade Linie.'
        : fails.has('data') ? (navigator.onLine === false ? 'Hier sind keine Wegdaten gespeichert – gerade Linie. Speichere das Gebiet vorher offline.' : 'Wegdaten gerade nicht erreichbar – gerade Linie')
        : P.ski ? 'Keine passende Piste gefunden – probier eine schwerere Stufe oder setz Zwischenpunkte' : 'Kein passender Weg gefunden – probier „Alpin“ oder setz Zwischenpunkte', 5000);
    }
  }
  function planAll() {
    const pts = [], seg = [];
    let hours = 0, maxS = 0, fer = false, lifts = 0, maxDf = 0, lineM = 0, ok = true;
    plan.legs.forEach((leg) => {
      if (!leg) { ok = false; return; }
      const off = pts.length ? pts.length - 1 : 0;
      for (const p of leg.parts) seg.push([p.i0 + off, p.i1 + off, p.col || null, p.m]);
      pts.push(...(pts.length ? leg.pts.slice(1) : leg.pts));
      if (leg.info.hours != null) hours += leg.info.hours; else { const st2 = computeStats(leg.pts); hours += walkTime(st2.d, st2.up, st2.down); }
      maxS = Math.max(maxS, leg.info.maxS); fer = fer || leg.info.fer; lifts += leg.info.lifts; maxDf = Math.max(maxDf, leg.info.maxDf);
      if (leg.info.fail) lineM += 1;
    });
    return { pts, seg, hours, maxS, fer, lifts, maxDf, lineM, ok };
  }
  function gradeTxt(a, ski) {
    if (a.lineM) return a.maxS || a.maxDf || a.fer ? (ski ? (a.maxDf ? DF_INFO[a.maxDf][0] : '–') : (a.maxS ? 'bis ' + T_INFO[a.maxS][0] : '–')) + ' + Luftlinie' : 'Luftlinie';
    if (ski) return a.maxDf ? DF_INFO[a.maxDf][0] : '–';
    const t = (a.maxS ? 'bis ' + T_INFO[a.maxS][0] : '') + (a.fer ? (a.maxS ? ' + ' : '') + 'Klettersteig' : '');
    return t || (a.pts.length ? 'leicht' : '–');
  }
  function planStats() {
    const n = plan.wps.length, P = curProf();
    $('planHint').classList.toggle('hide', n >= 2);
    $('planHint').textContent = n === 0 ? (P.ski ? 'Tippe auf die Karte: zuerst Start (z. B. eine Bergstation), dann dein Ziel.' : 'Tippe auf die Karte: zuerst den Start, dann das Ziel. Die Route folgt den Wegen.')
      : 'Jetzt das Ziel antippen. Mehr Punkte = Zwischenziele.';
    $('planMe').classList.toggle('hide', !(n === 0 && lastPos));
    const a = planAll();
    $('planStats').classList.toggle('hide', n < 2);
    $('planCv').classList.toggle('hide', n < 2);
    $('planSave').disabled = n < 2 || !a.ok;
    $('planRev').disabled = $('planLoop').disabled = n < 2;
    if (n < 2 || !a.pts.length) { $('planStat').textContent = n ? '1 Punkt gesetzt' : ''; drawPlanProfile(null); return; }
    const s = computeStats(a.pts);
    $('plDist').textContent = fmtDist(s.d);
    $('plUp').textContent = fmtInt(s.up) + ' m'; $('plDown').textContent = fmtInt(s.down) + ' m';
    $('plMax').textContent = s.max != null ? fmtInt(s.max) + ' m' : '–';
    $('plTimeL').textContent = P.ski ? 'Zeit ca.' : 'Gehzeit';
    $('plTime').textContent = fmtDur(P.ski ? a.hours : walkTime(s.d, s.up, s.down));
    $('plGrade').textContent = gradeTxt(a, P.ski);
    $('planStat').textContent = !a.ok ? 'Route wird berechnet …' : a.lineM ? 'Teils gerade Linie – kein passender Weg' : P.ski ? `${a.lifts} Lift${a.lifts === 1 ? '' : 'e'} · Abfahrt ${fmtInt(s.down)} Hm` : `${n} Punkte · ${PROF[plan.prof].n}`;
    drawPlanProfile(a.pts, s);
  }
  function drawPlanProfile(pts, s) {
    const cv = $('planCv'), dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !pts) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const es = pts.map((p) => p[2]).filter((v) => v != null); if (es.length < 2) return;
    let lo = Math.min(...es), hi = Math.max(...es); const pad = Math.max(15, (hi - lo) * 0.1); lo -= pad; hi += pad;
    const L = 36, T = 4, ph = H - T - 14, pw = W - L - 4, total = s.d || 1;
    const X = (d) => L + d / total * pw, Y = (e) => T + (1 - (e - lo) / (hi - lo)) * ph;
    g.fillStyle = '#93a1a8'; g.font = '10px system-ui'; g.textAlign = 'right'; g.textBaseline = 'middle';
    g.fillText(fmtInt(hi - pad), L - 4, Y(hi - pad)); g.fillText(fmtInt(lo + pad), L - 4, Y(lo + pad));
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText(fmtDist(total), W - 20, H - 2);
    const grd = g.createLinearGradient(0, T, 0, T + ph); grd.addColorStop(0, 'rgba(255,90,31,.5)'); grd.addColorStop(1, 'rgba(255,90,31,.03)');
    g.beginPath(); let st = false, lx = L;
    for (let i = 0; i < pts.length; i++) { if (pts[i][2] == null) continue; const x = X(s.cum[i]), y = Y(pts[i][2]); if (!st) { g.moveTo(x, T + ph); g.lineTo(x, y); st = true; } else g.lineTo(x, y); lx = x; }
    g.lineTo(lx, T + ph); g.closePath(); g.fillStyle = grd; g.fill();
    g.beginPath(); st = false;
    for (let i = 0; i < pts.length; i++) { if (pts[i][2] == null) continue; const x = X(s.cum[i]), y = Y(pts[i][2]); st ? g.lineTo(x, y) : (g.moveTo(x, y), st = true); }
    g.strokeStyle = ACC; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  }
  function planName() {
    const nm = (p) => {
      const o = nearestPoi(p.lng, p.lat, ['hut', 'whut', 'peak', 'stn'], 400);
      return o && o.name ? o.name : '';
    };
    const a = nm(plan.wps[0]), b = nm(plan.wps[plan.wps.length - 1]);
    if (a && b && a !== b) return `${a} – ${b}`;
    if (b) return (plan.prof === 'ski' ? 'Skiroute ' : 'Route ') + b;
    if (a) return 'Route ab ' + a;
    return (plan.prof === 'ski' ? 'Skiroute ' : 'Meine Route ') + new Date().toLocaleDateString('de-DE');
  }
  function planSave() {
    const a = planAll(); if (!a.ok || a.pts.length < 2) return;
    let pts = a.pts, seg = a.seg;
    if (pts.length > 4000) { const k = Math.ceil(pts.length / 4000); const idx = []; for (let i = 0; i < pts.length; i += k) idx.push(i); if (idx[idx.length - 1] !== pts.length - 1) idx.push(pts.length - 1);
      const map2 = (i) => { let lo = 0; while (lo < idx.length - 1 && idx[lo + 1] <= i) lo++; return lo; };
      seg = seg.map(([i0, i1, c, m]) => [map2(i0), map2(i1), c, m]).filter((x) => x[1] > x[0]); pts = idx.map((i) => pts[i]); }
    const s = computeStats(pts), P = curProf();
    const name = ($('planName').value || '').trim() || planName();
    const old = plan.editId && tours().find((x) => x.id === plan.editId);
    const t = { id: old ? old.id : Date.now().toString(36), name, pts, wpts: [], d: s.d, up: s.up, down: s.down, max: s.max,
      plan: { wps: plan.wps, prof: plan.prof, maxD: plan.maxD }, kind: P.ski ? 'ski' : 'hike', grade: gradeTxt(a, P.ski),
      seg: seg.filter((x) => x[2]).map((x) => [x[0], x[1], x[2]]), time: P.ski ? a.hours : null };
    const all = old ? tours().map((x) => (x.id === t.id ? t : x)) : [t, ...tours()];
    if (!ls.set('bk-tours', all)) { ls.set('bk-tours', all.slice(0, Math.max(1, all.length - 3))); toast('Speicher für Touren fast voll – älteste entfernt'); }
    ls.set('bk-plan', null); planHist.length = 0;
    plan.editId = null; plan.wps = []; plan.legs = [];
    planClose();
    showTour(t, true);
    toast(`„${name}“ gespeichert – unter „Touren“ findest du sie wieder`, 3500);
  }
  document.querySelectorAll('#planSeg button').forEach((b) => b.onclick = () => {
    plan.prof = b.dataset.p;
    if (plan.prof === 'ski' && !skiOn) setSki(true);
    planRoute();
  });
  document.querySelectorAll('#planSki button').forEach((b) => b.onclick = () => { plan.maxD = +b.dataset.d; planRoute(); });
  $('planClose').onclick = () => planClose();
  $('planUndo').onclick = () => { const s2 = planHist.pop(); if (s2 == null) return; plan.wps = JSON.parse(s2); planRoute(); };
  $('planRev').onclick = () => { planPush(); const w = plan.wps.slice().reverse(); w.forEach((p, i) => { p.line = i < w.length - 1 ? !!w[i + 1].line : false; }); plan.wps = w.map((p) => ({ ...p })); planRoute(); };
  $('planLoop').onclick = () => { if (plan.wps.length < 2) return; planPush(); plan.wps.push({ lng: plan.wps[0].lng, lat: plan.wps[0].lat }); planRoute(); };
  $('planClear').onclick = () => { if (!plan.wps.length) return; planPush(); plan.wps = []; plan.editId = null; planRoute(); toast('Neu anfangen – „Rückgängig“ holt die Route zurück'); };
  $('planMe').onclick = () => { if (!lastPos) return; planPush(); plan.wps.unshift({ lng: +lastPos.coords.longitude.toFixed(6), lat: +lastPos.coords.latitude.toFixed(6) }); planRoute(); };
  $('planSave').onclick = () => {
    $('planName').value = plan.editId ? ((tours().find((x) => x.id === plan.editId) || {}).name || planName()) : planName();
    $('planBtns').classList.add('hide'); $('planNameRow').classList.remove('hide');
  };
  $('planOk').onclick = planSave;
  $('planName').addEventListener('keydown', (e) => { if (e.key === 'Enter') planSave(); });
  addEventListener('resize', () => { if (plan.on) planStats(); });
  function routeTo(lng, lat) {
    const wp = { lng: +lng.toFixed(6), lat: +lat.toFixed(6) };
    if (popup) popup.remove();
    if (lastPos) planOpen({ wps: [{ lng: +lastPos.coords.longitude.toFixed(6), lat: +lastPos.coords.latitude.toFixed(6) }, wp], prof: skiOn ? 'ski' : undefined });
    else { planOpen({ wps: [wp], prof: skiOn ? 'ski' : undefined }); toast('Startpunkt gesetzt – jetzt das Ziel antippen'); }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-route]');
    if (!b) return;
    const [lng, lat] = b.dataset.route.split(',').map(Number);
    routeTo(lng, lat);
  });

  // ---------- Training: Kletterhallen, Fels, Bouldern, Klettersteige, Eis & Drytooling ----------
  const CLB_INFO = {
    gym: ['Kletterhalle', '#6b3fa0', 'Bei jedem Wetter – ideal für Technik und Kraft.'],
    wall: ['Kletterwand', '#6b3fa0', 'Künstliche Wand im Freien.'],
    crag: ['Klettergarten / Fels', '#6b3fa0', 'Echter Fels – Helm auf, Absicherung vor Ort prüfen.'],
    boulder: ['Bouldern', '#8e5cc4', 'Ohne Seil in Absprunghöhe – Crashpad mitnehmen.'],
    ferrata: ['Klettersteig', '#7b1fa2', 'Gutes Training für Trittsicherheit und Ausdauer am Fels. Klettersteigset, Gurt und Helm nötig.'],
    ice: ['Eisklettern', '#1f7fc4', 'Eisfall: nur bei stabiler Kälte. Eis kann brechen, oft Lawinengefahr im Zustieg – vorher Verhältnisse und Lawinenlage prüfen.'],
    dry: ['Drytooling / Mixed', '#1f7fc4', 'Mit Eisgeräten am Fels – perfekt, um die Technik fürs Eis auch ohne Eis zu üben.'],
  };
  const tr = { list: [], f: 'all', r: ls.get('bk-train-r', 50), busy: false, at: null };
  function trainFind(lng, lat) { let best = null, bd = 60; for (const o of tr.list) { const d = dist([lng, lat], [o.x, o.y]); if (d < bd) { bd = d; best = o; } } return best; }
  function clbPopup(o) {
    const ci = CLB_INFO[o.ct] || CLB_INFO.crag;
    const rows = [];
    if (o.g) rows.push(['Schwierigkeit', esc(o.g)]);
    if (o.sc) rows.push(['Klettersteig', esc(o.sc)]);
    if (o.rt) rows.push(['Routen', esc(o.rt)]);
    if (o.len) rows.push(['Länge', esc(o.len) + (/^\d+$/.test(o.len) ? ' m' : '')]);
    if (o.rk) rows.push(['Fels', esc({ limestone: 'Kalk', granite: 'Granit', gneiss: 'Gneis', sandstone: 'Sandstein', dolomite: 'Dolomit', conglomerate: 'Konglomerat', quartzite: 'Quarzit', porphyry: 'Porphyr', basalt: 'Basalt', slate: 'Schiefer' }[o.rk] || o.rk)]);
    if (o.ori) rows.push(['Ausrichtung', esc(o.ori)]);
    const kind = [o.bolt ? 'gebohrt (Sportklettern)' : '', o.tr ? 'Toprope möglich' : ''].filter(Boolean).join(', ');
    if (kind) rows.push(['Art', kind]);
    if (o.oh) rows.push(['Geöffnet', esc(o.oh.replace(/;/g, '; '))]);
    if (o.fee === 'yes') rows.push(['Eintritt', 'kostenpflichtig']);
    if (o.phone) rows.push(['Telefon', `<a href="tel:${esc(o.phone.replace(/[^+\d]/g, ''))}">${esc(o.phone)}</a>`]);
    if (o.web) rows.push(['Web', `<a href="${esc(/^https?:/.test(o.web) ? o.web : 'https://' + o.web)}" target="_blank" rel="noopener">Webseite öffnen</a>`]);
    const here = lastPos ? [lastPos.coords.longitude, lastPos.coords.latitude] : null;
    showPopup([o.x, o.y], `<div class="tp"><b><i class="dotc" style="background:${ci[1]}"></i>${esc(o.name || ci[0])}</b><small>${ci[0]}${here ? ' · ' + fmtDist(dist(here, [o.x, o.y])) + ' von dir' : ''}</small>
      ${rows.length ? `<table class="pt">${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</table>` : ''}<small>${esc(ci[2])}</small></div>
      <div class="row"><button class="btn sm pbtn" data-route="${o.x},${o.y}">${lastPos ? 'Route hierher' : 'Route ab hier'}</button></div><small class="src">Daten: OpenStreetMap – vor Ort immer selbst einschätzen</small>`);
  }
  async function trainSearch(force) {
    const c = lastPos ? [lastPos.coords.longitude, lastPos.coords.latitude] : map.getCenter().toArray();
    tr.at = c;
    const cache = ls.get('bk-train', null);
    if (!force && cache && cache.r >= tr.r && dist(cache.c, c) < 5000) { tr.list = cache.items; renderTrain(); return; }
    if (navigator.onLine === false) {
      tr.list = cache ? cache.items : [];
      $('trainStat').textContent = cache ? `Offline – letzte Suche vom ${new Date(cache.t).toLocaleDateString('de-DE')}` : 'Offline – für die Suche brauchst du einmal Internet.';
      renderTrain(); return;
    }
    if (tr.busy) return; tr.busy = true;
    $('trainStat').textContent = 'Suche Trainingsorte …'; $('trainList').innerHTML = '';
    const a = `(around:${tr.r * 1000},${c[1].toFixed(5)},${c[0].toFixed(5)})`;
    let items = null;
    await ovAcquire();
    let j = null;
    try { j = await overpassFetch(`[out:json][timeout:90];(${CLB_Q(a)});out tags center qt;`, null, 95000); } finally { ovRelease(); tr.busy = false; }
    if (j) {
      items = [];
      const seen = new Set();
      for (const e of j.elements || []) {
        const t = e.tags || {}, ct = clbCat(t); if (!ct) continue;
        const x = e.lon != null ? e.lon : e.center && e.center.lon, y = e.lat != null ? e.lat : e.center && e.center.lat; if (x == null) continue;
        const key = ct + (t.name || '') + (t.name ? '' : x.toFixed(3) + y.toFixed(3)); if (seen.has(key)) continue; seen.add(key);
        const o = { k: 'clb', x: +x.toFixed(5), y: +y.toFixed(5), name: t.name || '', web: t.website || t['contact:website'] || t.url, oh: t.opening_hours, phone: t.phone || t['contact:phone'], ...clbPick(t) };
        for (const kk of Object.keys(o)) if (o[kk] == null) delete o[kk];
        items.push(o);
      }
    }
    if (!items) { tr.list = cache ? cache.items : []; $('trainStat').textContent = 'Server gerade nicht erreichbar' + (cache ? ' – zeige die letzte Suche' : ''); renderTrain(true); return; }
    tr.list = items; rebuildTrails();
    ls.set('bk-train', { c, r: tr.r, t: Date.now(), items: items.slice(0, 600) });
    renderTrain();
  }
  function renderTrain(keepStat) {
    const c = tr.at || (map ? map.getCenter().toArray() : [0, 0]);
    // dazu Orte aus geladenen/gespeicherten Wegdaten (offline)
    const all = [...tr.list];
    for (const j of osmTiles.values()) if (j) for (const p of j.pois) if (p.k === 'clb' && !all.some((o) => o.ct === p.ct && Math.abs(o.x - p.x) < 0.0005 && Math.abs(o.y - p.y) < 0.0005)) all.push(p);
    const withD = all.map((o) => ({ ...o, d: dist(c, [o.x, o.y]), b: brgOf(c, [o.x, o.y]) })).filter((o) => o.d <= tr.r * 1000);
    const cnt = (k) => withD.filter((o) => k === 'all' || o.ct === k || (k === 'ice' && o.ct === 'dry') || (k === 'gym' && o.ct === 'wall')).length;
    document.querySelectorAll('#trainF button').forEach((b) => { const n = cnt(b.dataset.f); b.querySelector('i').textContent = n; b.classList.toggle('on', b.dataset.f === tr.f); b.classList.toggle('none', !n); });
    document.querySelectorAll('#trainR button').forEach((b) => b.classList.toggle('on', +b.dataset.r === tr.r));
    const list = withD.filter((o) => tr.f === 'all' || o.ct === tr.f || (tr.f === 'ice' && o.ct === 'dry') || (tr.f === 'gym' && o.ct === 'wall')).sort((a, b) => a.d - b.d).slice(0, 80);
    if (!keepStat) $('trainStat').textContent = `${withD.length} Orte im Umkreis von ${tr.r} km ${lastPos ? 'um dich' : 'um die Kartenmitte'}`;
    const dir = (b) => ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
    $('trainList').innerHTML = list.length ? list.map((o, i) => {
      const ci = CLB_INFO[o.ct] || CLB_INFO.crag;
      const det = [o.g, o.sc ? 'Klettersteig ' + o.sc : '', o.rt ? o.rt + ' Routen' : '', o.len && /^\d+$/.test(o.len) ? o.len + ' m' : ''].filter(Boolean).join(' · ');
      return `<button class="item sk" data-ti="${i}"><span class="dotc" style="background:${ci[1]};width:12px;height:12px"></span><div class="t"><b>${esc(o.name || ci[0])}</b><span>${esc(ci[0])} · ${fmtDist(o.d)} ${dir(o.b)}${det ? ' · ' + esc(det) : ''}</span></div></button>`;
    }).join('') : `<div class="empty">${tr.busy ? '' : tr.f === 'ice' ? 'Keine Eisfälle oder Drytooling-Spots eingetragen – probier einen größeren Umkreis.' : 'Hier ist nichts eingetragen – probier einen größeren Umkreis.'}</div>`;
    $('trainList').querySelectorAll('[data-ti]').forEach((el) => el.onclick = () => {
      const o = list[+el.dataset.ti]; setSheet(null);
      map.flyTo({ center: [o.x, o.y], zoom: Math.max(map.getZoom(), 14), duration: 900 });
      map.once('moveend', () => clbPopup(o));
    });
    $('trainTip').textContent = tr.f === 'ice' ? 'Tipp: Die Eisgeräte-Technik lernst du am sichersten in einem Kurs (Alpenverein oder Bergschule). Drytooling-Gärten sind gut zum Üben, wenn kein Eis da ist.'
      : tr.f === 'ferrata' ? 'Tipp: Klettersteige trainieren Ausdauer, Trittsicherheit und Schwindelfreiheit fürs Bergsteigen. Fang mit A/B an.'
      : tr.f === 'gym' ? 'Tipp: In der Halle kannst du regelmäßig Kraft und Technik trainieren – auch im Winter.' : 'Tipp: Für alpines Klettern hilft die Mischung: Halle für Kraft, Fels für Gefühl, Klettersteige für Ausdauer.';
  }
  document.querySelectorAll('#trainF button').forEach((b) => b.onclick = () => { tr.f = b.dataset.f; renderTrain(true); });
  document.querySelectorAll('#trainR button').forEach((b) => b.onclick = () => { tr.r = +b.dataset.r; ls.set('bk-train-r', tr.r); trainSearch(false); });
  $('bTrain').onclick = () => setSheet('sTrain');
  $('trainRefresh').onclick = () => trainSearch(true);

  // ---------- Gipfel-Finder (Kamera oder 3D-Panorama) ----------
  // Liest Gipfel direkt aus den Kartenkacheln (geht offline, wenn das Gebiet gespeichert ist)
  const td = new TextDecoder();
  // Punkte direkt aus den Vektorkacheln lesen (Gipfel, Orte) – geht offline, wenn das Gebiet gespeichert ist
  function mvtPoints(buf, tz, tx, ty, want) {
    const b = new Uint8Array(buf); let p = 0;
    const vi = () => { let r = 0, sh = 0, c; do { c = b[p++]; r += (c & 0x7f) * 2 ** sh; sh += 7; } while (c & 0x80 && p < b.length); return r; };
    const skip = (w) => { if (w === 0) vi(); else if (w === 1) p += 8; else if (w === 2) { const l = vi(); p += l; } else if (w === 5) p += 4; else p = b.length; };
    const zig = (u) => (u % 2 ? -(u + 1) / 2 : u / 2);
    const out = [];
    while (p < b.length) {
      const tag = vi(), f = tag >> 3, w = tag & 7;
      if (f !== 3 || w !== 2) { skip(w); continue; }
      const len = vi(), end = p + len;
      let name = '', extent = 4096; const keys = [], vals = [], feats = [];
      while (p < end) {
        const t = vi(), ff = t >> 3, ww = t & 7;
        if (ff === 1 && ww === 2) { const l = vi(); name = td.decode(b.subarray(p, p + l)); p += l; if (!want.includes(name)) { p = end; break; } }
        else if (ff === 2 && ww === 2) { const l = vi(); feats.push([p, p + l]); p += l; }
        else if (ff === 3 && ww === 2) { const l = vi(); keys.push(td.decode(b.subarray(p, p + l))); p += l; }
        else if (ff === 4 && ww === 2) {
          const l = vi(), e = p + l; let v = null;
          while (p < e) {
            const t2 = vi(), f2 = t2 >> 3, w2 = t2 & 7;
            if (f2 === 1 && w2 === 2) { const l2 = vi(); v = td.decode(b.subarray(p, p + l2)); p += l2; }
            else if (f2 === 2) { v = new DataView(b.buffer, b.byteOffset + p, 4).getFloat32(0, true); p += 4; }
            else if (f2 === 3) { v = new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0, true); p += 8; }
            else if (f2 === 4 || f2 === 5) v = vi();
            else if (f2 === 6) v = zig(vi());
            else if (f2 === 7) v = !!vi();
            else skip(w2);
          }
          vals.push(v);
        }
        else if (ff === 5 && ww === 0) extent = vi();
        else skip(ww);
      }
      if (!want.includes(name)) { p = end; continue; }
      for (const [s0, e0] of feats) {
        p = s0; const pr = {}; let g = null, type = 0;
        while (p < e0) {
          const t = vi(), ff = t >> 3, ww = t & 7;
          if (ff === 2 && ww === 2) { const l = vi(), e = p + l; while (p < e) { const k = vi(), v = vi(); pr[keys[k]] = vals[v]; } }
          else if (ff === 3 && ww === 0) type = vi();
          else if (ff === 4 && ww === 2) { const l = vi(), e = p + l; const cmd = vi(); if ((cmd & 7) === 1) g = [zig(vi()), zig(vi())]; p = e; }
          else skip(ww);
        }
        if (type !== 1 || !g) continue;
        const n2 = 2 ** tz, lng = (tx + g[0] / extent) / n2 * 360 - 180;
        const lat = 180 / Math.PI * Math.atan(Math.sinh(Math.PI - 2 * Math.PI * (ty + g[1] / extent) / n2));
        out.push({ l: name, pr, lng, lat });
      }
      p = end;
    }
    return out;
  }
  const brgOf = (a, b) => {
    const r = Math.PI / 180, y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
    const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  };
  const AR_R = 32000, Rk = 2 * 6371000 / (1 - 0.13);
  async function hiddenBy(lng, lat, it, eye, tol) {
    // Sichtprüfung: liegt Gelände zwischen dir und dem Ziel? (nah genau, fern gröber)
    const n = Math.min(36, Math.max(6, Math.round(it.d / 600)));
    for (let i = 1; i < n; i++) {
      const t = i / n, dd = it.d * t;
      const e = await elevAt(lng + (it.lng - lng) * t, lat + (it.lat - lat) * t, dd > 6000 ? 9 : 11);
      if (e == null) continue;
      if (Math.atan2(e - eye - dd * dd / Rk, dd) > it.ang + tol) return true;
    }
    return false;
  }
  async function computeView(lng, lat, onProgress) {
    const z = 11, dLat = AR_R / 111320, dLng = AR_R / (111320 * Math.cos(lat * Math.PI / 180));
    const r = tileRange([lng - dLng, lat - dLat, lng + dLng, lat + dLat], z);
    const jobs = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) jobs.push([x, y]);
    const all = new Map(); let done = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (;;) {
        const j = jobs.shift(); if (!j) return;
        const buf = await loadTile('omt', z, j[0], j[1]);
        if (buf && buf.byteLength) for (const f of mvtPoints(buf, z, j[0], j[1], ['mountain_peak', 'place'])) {
          const pr = f.pr, nm = pr['name:de'] || pr.name_de || pr.name; if (!nm) continue;
          if (f.l === 'mountain_peak') { if ((pr.class === 'peak' || pr.class === 'volcano') && pr.ele) all.set('p' + nm + pr.ele, { kind: 'peak', name: nm, ele: +pr.ele, rank: pr.rank || 99, lng: f.lng, lat: f.lat }); }
          else if (['city', 'town', 'village'].includes(pr.class)) all.set('o' + nm, { kind: 'place', name: nm, cls: pr.class, rank: pr.class === 'city' ? 1 : pr.class === 'town' ? 3 : 6, lng: f.lng, lat: f.lat });
        }
        onProgress && onProgress(++done / (done + jobs.length) * 0.8);
      }
    }));
    // Hütten aus den Wegdaten (gespeichert oder schon geladen)
    const hr = tileRange([lng - dLng * 0.45, lat - dLat * 0.45, lng + dLng * 0.45, lat + dLat * 0.45], OZ);
    for (let x = hr.x0; x <= hr.x1; x++) for (let y = hr.y0; y <= hr.y1; y++) {
      const j = osmTiles.get(x + '/' + y) || await getOsmTile(x, y, { cacheOnly: true });
      if (j) for (const p of j.pois) if ((p.k === 'hut' || p.k === 'whut') && p.name) all.set('h' + p.name, { kind: 'hut', name: p.name, ele: parseFloat(p.ele) || null, rank: p.k === 'hut' ? 5 : 8, lng: p.x, lat: p.y, wh: p.k === 'whut' });
    }
    const eyeGround = await elevAt(lng, lat);
    const eye = (eyeGround != null ? eyeGround : 1000) + 2;
    const list = [];
    for (const it of all.values()) {
      const d = dist([lng, lat], [it.lng, it.lat]);
      if (d < (it.kind === 'peak' ? 250 : 120) || d > (it.kind === 'peak' ? AR_R : it.kind === 'hut' ? 15000 : 22000)) continue;
      if (it.kind !== 'peak') { const g = await elevAt(it.lng, it.lat); if (g == null) continue; it.ele = it.ele || g; it.te = g + (it.kind === 'hut' ? 6 : 15); } else it.te = it.ele;
      list.push({ ...it, d, ang: Math.atan2(it.te - eye - d * d / Rk, d), brg: brgOf([lng, lat], [it.lng, it.lat]) });
    }
    const peaks = list.filter((i) => i.kind === 'peak').sort((a, b) => (a.rank - b.rank) || (a.d - b.d)).slice(0, 220);
    const huts = list.filter((i) => i.kind === 'hut').sort((a, b) => a.d - b.d).slice(0, 30);
    const places = list.filter((i) => i.kind === 'place').sort((a, b) => (a.rank - b.rank) || (a.d - b.d)).slice(0, 30);
    const cand = [...peaks, ...huts, ...places].sort((a, b) => a.d - b.d);
    const vis = []; let k = 0;
    for (const it of cand) {
      if (!(await hiddenBy(lng, lat, it, eye, it.kind === 'peak' ? 0.004 : 0.002))) vis.push(it);
      if (++k % 20 === 0 && onProgress) onProgress(0.8 + 0.2 * k / cand.length);
    }
    return { eye, items: vis };
  }
  // Deine Tour im Kamerabild: Punkte bis 4 km, mit Sichtprüfung
  async function computeRouteView(lng, lat, eye) {
    const t = activeTour; if (!t || !t.pts || t.pts.length < 2) return null;
    const pts = t.pts, R = 4000, raw = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const da = dist([lng, lat], a), db = dist([lng, lat], b);
      if (da > R && db > R) continue;
      const seg = dist(a, b), n = Math.max(1, Math.ceil(seg / 25));
      for (let k = 0; k < n; k++) { const f = k / n; raw.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] != null && b[2] != null ? a[2] + (b[2] - a[2]) * f : null, i]); }
    }
    let step = Math.ceil(raw.length / 450) || 1;
    const out = [];
    for (let i = 0; i < raw.length; i += step) {
      const [x, y, e0, idx] = raw[i];
      const d = dist([lng, lat], [x, y]); if (d < 35) { out.push({ near: true, d }); continue; }
      const g = e0 != null ? e0 : await elevAt(x, y); if (g == null) { out.push(null); continue; }
      const it = { lng: x, lat: y, d, ang: Math.atan2(g + 0.5 - eye - d * d / Rk, d), brg: brgOf([lng, lat], [x, y]), idx };
      it.vis = d < 60 || !(await hiddenBy(lng, lat, it, eye, 0.003));
      out.push(it);
    }
    // Nur der Teil vor dir: ab dem nächstgelegenen Punkt der Route
    let ni = 0; for (let i = 0; i < out.length; i++) if (out[i] && out[i].d < out[ni].d) ni = i;
    const ahead = out.slice(ni).map((it) => (it && !it.near ? it : null));
    const end = pts[pts.length - 1], dEnd = dist([lng, lat], end);
    let goal = null;
    if (dEnd > 60 && dEnd < 30000) {
      const g = end[2] != null ? end[2] : await elevAt(end[0], end[1]);
      if (g != null) { goal = { kind: 'goal', name: t.name, lng: end[0], lat: end[1], d: dEnd, ele: g, ang: Math.atan2(g + 2 - eye - dEnd * dEnd / Rk, dEnd), brg: brgOf([lng, lat], end), rank: 0 }; goal.hid = await hiddenBy(lng, lat, goal, eye, 0.003); }
    }
    return { pts: ahead, goal };
  }
  // Wo bin ich? Weg unter dir, nächste Hütte, nächster Ort
  function whereInfo(lng, lat, items) {
    let tr = null, bd = 40;
    const q = 0.0007;
    for (const j of osmTiles.values()) {
      if (!j) continue;
      const scan = (arr, kind) => {
        for (const w of arr) {
          const c = w.c;
          for (let i = 1; i < c.length; i++) {
            const a = c[i - 1], b = c[i];
            if (Math.min(a[0], b[0]) - q > lng || Math.max(a[0], b[0]) + q < lng || Math.min(a[1], b[1]) - q > lat || Math.max(a[1], b[1]) + q < lat) continue;
            const d = segDist([lng, lat], a, b); if (d < bd) { bd = d; tr = { kind, w }; }
          }
        }
      };
      scan(j.ways, 'p'); scan(j.net || [], 'n');
    }
    let hut = null;
    for (const j of osmTiles.values()) if (j) for (const p of j.pois) {
      if ((p.k !== 'hut' && p.k !== 'whut') || !p.name) continue;
      const d = dist([lng, lat], [p.x, p.y]); if (d > 40 && (!hut || d < hut.d)) hut = { name: p.name, d, brg: brgOf([lng, lat], [p.x, p.y]) };
    }
    let place = null;
    for (const it of items || []) if (it.kind === 'place' && (!place || it.d < place.d)) place = it;
    return { tr, hut, place };
  }

  const ar = { open: false, mode: 'cam', stream: null, items: [], eye: 0, pos: null, viewPos: null, raf: 0, off: ls.get('bk-ar-off', 0), sH: null, sP: null, labels: [], panoBrg: null, saved: null,
    route: null, where: null, busy: false, miniB: null, miniC: null };
  const VFOV = 63.5;
  const PANO_HIDE = ['contour', 'contour-label', 'trail-case', 'trail', 'trail-alpine', 'ferrata', 'trail-warn', 'trail-ref', 'path-halo', 'path', 'track', 'path-name',
    'road-case', 'road', 'road-name', 'rail', 'aerialway', 'aerialway-dots', 'aerial-name', 'building', 'regions-line', 'border4', 'huts', 'shelter', 'springs', 'sos-pts', 'water-poi', 'saddle', 'place',
    'trk', 'trk-case', 'trk-pts', 'trk-wpt', 'spur', 'spur-pts', 'ski-case', 'ski-piste', 'ski-route', 'ski-tour', 'ski-sled', 'ski-nordic', 'ski-hike', 'ski-ref', 'ski-name', 'ski-areaname', 'ski-stn', 'ski-lift-name', 'ski-lift-arrow', 'ski-area'];
  function arCounts(items) {
    const n = (k) => items.filter((i) => i.kind === k).length;
    const parts = [[n('peak'), 'Gipfel', 'Gipfel'], [n('hut'), 'Hütte', 'Hütten'], [n('place'), 'Ort', 'Orte']].filter((p) => p[0]).map((p) => `${p[0]} ${p[0] === 1 ? p[1] : p[2]}`);
    return parts.length ? parts.join(' · ') + ' sichtbar' : 'Nichts Bekanntes in Sicht';
  }
  async function arRefresh(first) {
    if (ar.busy) return; ar.busy = true;
    const p = ar.pos.slice();
    try {
      const res = await computeView(p[0], p[1], first ? (f) => { $('arStat').textContent = `Umgebung wird berechnet … ${Math.round(f * 100)} %`; } : null);
      if (!ar.open) return;
      ar.items = res.items; ar.eye = res.eye; ar.viewPos = p;
      ar.route = await computeRouteView(p[0], p[1], res.eye);
      ar.where = whereInfo(p[0], p[1], res.items);
      if (!ar.open) return;
      $('arStat').textContent = `${arCounts(res.items)} · du bist auf ${fmtInt(res.eye - 2)} m`;
      arWhereUi();
    } finally { ar.busy = false; }
  }
  function arWhereUi() {
    const w = ar.where; if (!w) return;
    let l1 = 'Abseits der Wege';
    if (w.tr) {
      const x = w.tr.w;
      if (w.tr.kind === 'p') l1 = [x.r ? 'Weg ' + x.r : '', x.n || (x.f ? 'Klettersteig' : 'Wanderweg')].filter(Boolean).join(' · ') + (x.s ? ` · ${T_INFO[x.s][0]}` : '');
      else l1 = (x.n || ['', 'Fußweg', 'Forstweg', 'Treppe', 'Reitweg', 'Radweg', 'Fußgängerzone', 'Wohnstraße', 'Straße', 'Straße', 'Zufahrt', 'Straße', 'Straße', 'Straße', 'Hauptstraße'][x.h]);
    }
    $('arW1').innerHTML = `<b>Du bist hier:</b> ${esc(l1)}`;
    $('arW2').innerHTML = w.hut ? `<i class="arr" data-b="${w.hut.brg.toFixed(1)}">↑</i>${esc(w.hut.name)} · ${fmtDist(w.hut.d)}` : (w.place ? `<i class="arr" data-b="${w.place.brg.toFixed(1)}">↑</i>${esc(w.place.name)} · ${fmtDist(w.place.d)}` : '');
    let l3 = '';
    if (activeTour && ar.route) {
      if (nav && navAlong != null && prof) l3 = `Tour: ${fmtDist(navAlong)} von ${fmtDist(prof.d)}`;
      else if (ar.route.goal) l3 = `<i class="arr" data-b="${ar.route.goal.brg.toFixed(1)}">↑</i>Tour-Ziel · ${fmtDist(ar.route.goal.d)}`;
    }
    $('arW3').innerHTML = l3;
    $('arW3').classList.toggle('hide', !l3);
  }
  function arPosUpdate(p) {
    if (!ar.open) return;
    const ll = [p.coords.longitude, p.coords.latitude];
    if (!ar.pos || dist(ar.pos, ll) > 15) ar.pos = ll;
    if (ar.viewPos && dist(ar.viewPos, ll) > 150 && !ar.busy) arRefresh(false);
  }
  // Mini-Karte im Kamerabild: zeigt, wo du bist (Blickrichtung immer oben)
  function miniEnsure() {
    if (mini) { mini.resize(); return; }
    try {
      mini = new maplibregl.Map({ container: 'arMiniMap', style: addRuntimeSources(buildStyle()), center: ar.pos, zoom: 14.4, bearing: 0, interactive: false, attributionControl: false,
        fadeDuration: 0, maxPitch: 0, canvasContextAttributes: { antialias: true } });
    } catch (e) { mini = null; $('arMini').classList.add('hide'); return; }
    mini.on('styleimagemissing', () => addIcons(mini));
    mini.on('load', () => {
      addIcons(mini);
      for (const [id, d] of Object.entries(srcData)) if (mini.getSource(id)) mini.getSource(id).setData(d);
      miniSync();
    });
  }
  function miniSync() {
    if (!mini || !mini.isStyleLoaded()) return;
    const vis = (l, v) => { if (mini.getLayer(l)) mini.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none'); };
    SKI_LAYERS.forEach((l) => vis(l, skiOn)); SKI_HIDE.forEach((l) => vis(l, !skiOn));
    ['me', 'me-cone', 'me-acc', 'me-acc-line', 'regions-line', 'contour-label', 'cursor'].forEach((l) => vis(l, false));
  }
  $('arMini').onclick = () => {
    const big = !$('arMini').classList.contains('big');
    $('arMini').classList.toggle('big', big); $('ar').classList.toggle('minibig', big);
    if (mini) { mini.resize(); mini.jumpTo({ zoom: big ? 15 : 14.4 }); }
    ar.miniB = null;
  };

  async function arOpen() {
    if (!map) return;
    const p = lastPos ? [lastPos.coords.longitude, lastPos.coords.latitude] : map.getCenter().toArray();
    ar.pos = p; ar.open = true; ar.items = []; ar.route = null; ar.where = null; ar.miniB = null;
    $('ar').classList.remove('hide'); document.body.classList.add('ar-on');
    $('arStat').textContent = lastPos ? 'Umgebung wird berechnet …' : 'Ohne GPS: Blick von der Kartenmitte';
    $('arW1').innerHTML = '<b>Du bist hier:</b> …'; $('arW2').innerHTML = ''; $('arW3').classList.add('hide');
    $('arHint').classList.remove('fade'); clearTimeout(ar.hintT); ar.hintT = setTimeout(() => $('arHint').classList.add('fade'), 6000);
    startCompass();
    if (watchId == null && 'geolocation' in navigator) { follow = false; gpsStart(); locBtn(); }
    const camOk = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    await arMode(camOk && ar.mode === 'cam' ? 'cam' : 'pano');
    miniEnsure(); miniSync();
    await arRefresh(true);
    if (!ar.open) return;
    if (ar.mode === 'pano') arPanoCamera();
    arLoop();
  }
  async function arMode(m) {
    ar.mode = m;
    document.querySelectorAll('#arSeg button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
    $('ar').classList.toggle('pano', m === 'pano');
    if (m === 'cam') {
      try {
        if (!ar.stream) ar.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        const v = $('arCam'); v.srcObject = ar.stream; await v.play().catch(() => {});
        arPanoEnd();
      } catch (e) {
        toast('Kamera nicht erlaubt – ich zeige dir die 3D-Ansicht', 3500);
        return arMode('pano');
      }
    } else {
      arStopCam();
      if (ori.h != null) ar.panoBrg = ori.h; else if (ar.panoBrg == null) ar.panoBrg = map.getBearing();
      arPanoCamera();
    }
    ar.miniB = null;
  }
  function arStopCam() { if (ar.stream) { ar.stream.getTracks().forEach((t) => t.stop()); ar.stream = null; } $('arCam').srcObject = null; }
  function arPanoCamera() {
    if (!ar.pos) return;
    if (!ar.saved) {
      ar.saved = { c: map.getCenter(), z: map.getZoom(), b: map.getBearing(), p: map.getPitch(), t: is3d };
      map.setTerrain({ source: 'terrain', exaggeration: 1 });
      try { map.setCenterClampedToGround(false); } catch (e) { /* ältere Version */ }
      if (map.getLayer('peaks')) map.setLayoutProperty('peaks', 'visibility', 'none');
      // Vordergrund aufräumen: Linien wirken in Augenhöhe verzerrt
      ar.hidden = PANO_HIDE.filter((l) => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
      ar.hidden.forEach((l) => map.setLayoutProperty(l, 'visibility', 'none'));
    }
    try {
      const c = map.calculateCameraOptionsFromCameraLngLatAltRotation(new maplibregl.LngLat(ar.pos[0], ar.pos[1]), (ar.eye || 1500) + 60, ar.panoBrg, 84);
      map.jumpTo({ center: c.center, zoom: c.zoom, pitch: c.pitch, bearing: c.bearing, elevation: c.elevation });
    } catch (e) {
      const r = Math.PI / 180, b = ar.panoBrg * r, dd = 9000;
      map.jumpTo({ center: [ar.pos[0] + Math.sin(b) * dd / (111320 * Math.cos(ar.pos[1] * r)), ar.pos[1] + Math.cos(b) * dd / 111320], zoom: 11.8, pitch: 74, bearing: ar.panoBrg });
    }
  }
  function arPanoEnd() {
    if (!ar.saved) return;
    const s2 = ar.saved; ar.saved = null;
    if (map.getLayer('peaks')) map.setLayoutProperty('peaks', 'visibility', 'visible');
    (ar.hidden || []).forEach((l) => map.setLayoutProperty(l, 'visibility', 'visible')); ar.hidden = null;
    try { map.setCenterClampedToGround(true); } catch (e) { /* */ }
    if (!s2.t) map.setTerrain(null); else map.setTerrain({ source: 'terrain', exaggeration: 1.25 });
    map.jumpTo({ center: s2.c, zoom: s2.z, bearing: s2.b, pitch: s2.p });
  }
  function arClose() {
    ar.open = false; cancelAnimationFrame(ar.raf);
    arStopCam(); arPanoEnd();
    $('ar').classList.add('hide'); document.body.classList.remove('ar-on');
    $('arLabels').innerHTML = ''; ar.labels = [];
    $('arMini').classList.remove('big'); $('ar').classList.remove('minibig');
    const cv = $('arRoute'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  }
  const angDiff = (a, b) => ((a - b + 540) % 360) - 180;
  function arLoop() {
    cancelAnimationFrame(ar.raf);
    const frame = () => {
      if (!ar.open) return;
      ar.raf = requestAnimationFrame(frame);
      const W = innerWidth, H = innerHeight, cx = W / 2, cy = H / 2;
      const pts = [];
      let head, proj;
      if (ar.mode === 'cam') {
        if (ori.h == null || ori.beta == null) { $('arHead').textContent = 'Kompass …'; return; }
        const h = ori.h + ar.off, pitch = ori.beta - 90;
        ar.sH = ar.sH == null ? h : (ar.sH + angDiff(h, ar.sH) * 0.18 + 360) % 360;
        ar.sP = ar.sP == null ? pitch : ar.sP + (pitch - ar.sP) * 0.18;
        const v = $('arCam'), vw = v.videoWidth || 1080, vh = v.videoHeight || 1920;
        const vertLong = Math.max(vw, vh), sc = Math.max(W / Math.min(vw, vh), H / vertLong);
        const f = (vertLong * sc / 2) / Math.tan(VFOV / 2 * Math.PI / 180);
        proj = (it) => {
          const db = angDiff(it.brg, ar.sH);
          if (Math.abs(db) > 70) return null;
          return [cx + f * Math.tan(db * Math.PI / 180), cy - f * Math.tan(it.ang - ar.sP * Math.PI / 180)];
        };
        head = ar.sH;
      } else {
        // gleiche Rechnung wie bei der Kamera, nur mit der 3D-Kamera der Karte (sitzt 58 m über Augenhöhe)
        const mb = map.getBearing(), pit = (map.getPitch() - 90) * Math.PI / 180;
        const fovV = map.getVerticalFieldOfView ? map.getVerticalFieldOfView() : 36.87, f = (H / 2) / Math.tan(fovV / 2 * Math.PI / 180);
        proj = (it) => {
          const db = angDiff(it.brg, mb); if (Math.abs(db) > 70) return null;
          const a = Math.atan2(Math.tan(it.ang) * it.d - 58, it.d);
          return [cx + f * Math.tan(db * Math.PI / 180), cy - f * Math.tan(a - pit)];
        };
        head = mb;
      }
      const items = ar.route && ar.route.goal ? [ar.route.goal, ...ar.items] : ar.items;
      for (const it of items) {
        const q = proj(it); if (!q) continue;
        if (q[0] < -60 || q[0] > W + 60 || (ar.mode === 'pano' && (q[1] < -40 || q[1] > H))) continue;
        pts.push({ pk: it, x: q[0], y: q[1] });
      }
      $('arHead').textContent = compassTxt(head);
      arDraw(pts);
      arDrawRoute(proj, W, H);
      // Pfeile im Infofeld drehen sich mit dir
      document.querySelectorAll('#arWhere .arr').forEach((el) => { el.style.transform = `rotate(${angDiff(+el.dataset.b, head).toFixed(0)}deg)`; });
      // Mini-Karte mitdrehen
      if (mini && ar.pos && (ar.miniB == null || Math.abs(angDiff(head, ar.miniB)) > 0.8 || ar.miniC !== ar.pos)) {
        ar.miniB = head; ar.miniC = ar.pos;
        mini.jumpTo({ center: ar.pos, bearing: head });
      }
    };
    frame();
  }
  function arDrawRoute(proj, W, H) {
    const cv = $('arRoute'), dpr = Math.min(2, devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const dir = $('arDir');
    if (!ar.route) { dir.classList.add('hide'); return; }
    const vis = [], hid = [];
    let onScreen = 0, prev = null, prevQ = null;
    for (const it of ar.route.pts) {
      const q = it ? proj(it) : null;
      if (q && prev && prevQ && Math.abs(q[0] - prevQ[0]) < W && Math.abs(q[1] - prevQ[1]) < H) {
        (it.vis && prev.vis ? vis : hid).push([prevQ, q]);
        if (q[0] > 0 && q[0] < W && q[1] > 0 && q[1] < H) onScreen++;
      }
      prev = it; prevQ = q;
    }
    const stroke = (segs, w, col, dash) => { if (!segs.length) return; g.beginPath(); for (const [a, b] of segs) { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); } g.setLineDash(dash || []); g.lineWidth = w; g.strokeStyle = col; g.stroke(); };
    g.lineCap = 'round'; g.lineJoin = 'round';
    stroke(hid, 2.5, 'rgba(255,255,255,.55)', [3, 7]);
    stroke(vis, 14, 'rgba(255,90,31,.28)');
    stroke(vis, 7, 'rgba(255,255,255,.9)');
    stroke(vis, 4.5, '#ff5a1f');
    g.setLineDash([]);
    // Route nicht im Bild? Pfeil zeigt, wohin du dich drehen musst
    if (!onScreen) {
      const near = ar.route.pts.find((it) => it && it.d > 60);
      if (near) {
        const db = angDiff(near.brg, ar.mode === 'cam' ? ar.sH : map.getBearing());
        dir.classList.remove('hide'); dir.classList.toggle('l', db < 0);
        dir.textContent = db < 0 ? `‹ Deine Route links (${Math.round(-db)}°)` : `Deine Route rechts (${Math.round(db)}°) ›`;
        return;
      }
    }
    dir.classList.add('hide');
  }
  function compassTxt(b) { const n = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(((b % 360) + 360) % 360 / 45) % 8]; return `${n} ${Math.round(((b % 360) + 360) % 360)}°`; }
  const KIND_TXT = { peak: '', hut: 'Hütte', place: 'Ort', goal: 'Ziel' };
  function arDraw(pts) {
    // Ziel zuerst, dann Hütten in der Nähe, wichtige und nahe Gipfel, dann Orte
    const pri = (q) => q.pk.kind === 'goal' ? -1000 : q.pk.kind === 'hut' ? (q.pk.d < 5000 ? -100 : 50) + q.pk.d / 1000 : q.pk.kind === 'place' ? 60 + q.pk.rank * 3 + q.pk.d / 2000 : q.pk.rank + q.pk.d / 4000;
    pts.sort((a, b) => pri(a) - pri(b));
    const placed = [], box = $('arLabels'), minTop = $('arTop').getBoundingClientRect().bottom + 6;
    const maxY = $('arBottom').getBoundingClientRect().top - 8;
    while (ar.labels.length < pts.length) { const el = document.createElement('div'); el.className = 'arl'; el.innerHTML = '<div class="arc"><b></b><span></span></div><i></i>'; box.appendChild(el); ar.labels.push(el); }
    let i = 0;
    for (const q of pts.slice(0, 18)) {
      if (q.y > maxY + 40 && q.pk.kind !== 'goal') continue;
      const el = ar.labels[i], it = q.pk;
      const dTxt = (it.d / 1000).toLocaleString('de-DE', { maximumFractionDigits: it.d < 10000 ? 1 : 0 }) + ' km';
      const sub = it.kind === 'peak' ? `${fmtInt(it.ele)} m · ${dTxt}` : it.kind === 'goal' ? `${it.hid ? 'hinter dem Hang · ' : ''}${dTxt}` : `${KIND_TXT[it.kind]} · ${dTxt}`;
      const key = it.kind + it.name;
      if (el.dataset.k !== key) { el.querySelector('b').textContent = it.kind === 'goal' ? 'Ziel: ' + it.name : it.name; el.dataset.w = ''; el.dataset.k = key; el.className = 'arl ' + it.kind; }
      el.querySelector('span').textContent = sub;
      el.style.display = 'block';
      if (!el.dataset.w) el.dataset.w = el.querySelector('.arc').offsetWidth || 120;
      const w = +el.dataset.w;
      let top = Math.min(q.y, maxY) - 74;
      for (let tries = 0; tries < 6; tries++) {
        const hit = placed.find((r2) => Math.abs(r2.x - q.x) < (r2.w + w) / 2 + 6 && Math.abs(r2.top - top) < 50);
        if (!hit) break; top = hit.top - 52;
      }
      if (top < minTop) { el.style.display = 'none'; continue; }
      placed.push({ x: q.x, top, w });
      el.style.transform = `translate(${q.x.toFixed(1)}px, ${top.toFixed(1)}px)`;
      // Schild am Rand ins Bild schieben, der Strich bleibt am Gipfel
      const W2 = innerWidth, off = Math.max(6, Math.min(W2 - 6 - w, q.x - w / 2)) - q.x;
      el.firstChild.style.left = off.toFixed(1) + 'px';
      el.querySelector('i').style.height = Math.max(8, Math.min(q.y, maxY + 30) - top - 40) + 'px';
      i++;
    }
    for (; i < ar.labels.length; i++) ar.labels[i].style.display = 'none';
  }
  // Wischen: in der Kamera zum Feinjustieren, im 3D zum Umsehen
  (function arSwipe() {
    let sx = null, base = 0;
    const el = $('arLabels');
    el.addEventListener('pointerdown', (e) => { sx = e.clientX; base = ar.mode === 'cam' ? ar.off : ar.panoBrg; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (sx == null) return;
      const dx = (e.clientX - sx) / innerWidth * 40;
      if (ar.mode === 'cam') ar.off = base - dx;
      else { ar.panoBrg = (base - dx * 2 + 360) % 360; arPanoCamera(); }
    });
    el.addEventListener('pointerup', () => { sx = null; if (ar.mode === 'cam') ls.set('bk-ar-off', ar.off); });
  })();
  $('bAr').onclick = arOpen;
  $('arClose').onclick = arClose;
  document.querySelectorAll('#arSeg button').forEach((b) => b.onclick = () => arMode(b.dataset.m));
  addEventListener('deviceorientation', () => {}, { passive: true });

  // ---------- Service Worker (App startet auch ohne Netz) ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    // Neue Version automatisch laden (die App speichert sich selbst für offline)
    const hadCtl = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadCtl || reloading) return;
      const go = () => { reloading = true; location.reload(); };
      if (!downloading && !nav && !ar.open) go();
      else toast('Neue Version da – sie startet beim nächsten Öffnen', 4000);
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
  }

  window.addEventListener('load', () => setTimeout(() => {
    const prof = $('profile');
    new ResizeObserver(() => drawProfile(-1)).observe(prof);
  }, 0));
  window.__bk = { elevAt, countRegion, computeView, ori, ar, arOpen, arMode, arClose, setSat, setSki, plan, planOpen, planTap, planClose, planAll, routeLeg, ensureGraph, osmTiles, get G() { return G; }, get map() { return map; } };
  start();
})();
