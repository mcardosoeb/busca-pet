/* global L */
import { fetchStreets } from './osm.js';
import { StreetNetwork } from './network.js';
import { haversine, formatDistance } from './geo.js';
import { loadSearch, saveSearch, clearSearch } from './storage.js';

const COLORS = { pending: '#e5484d', covered: '#30a46c', track: '#0090ff', next: '#8e4ec6' };
const MAX_ACCURACY = 35; // m: leituras de GPS piores que isso não marcam ruas
const MAX_SPEED = 20; // m/s: saltos mais rápidos que isso são erro de GPS
const MIN_STEP = 3; // m: distância mínima para registrar novo ponto no trajeto
const DEFAULT_CENTER = [-23.5505, -46.6333];

const $ = (sel) => document.querySelector(sel);

// ---------- Estado ----------
let search = null; // dados persistidos da busca ativa
let net = null; // StreetNetwork
let pieceLayers = [];
let tracking = false;
let watchId = null;
let wakeLock = null;
let follow = true;
let lastFix = null; // { latlon, time, accuracy }
let lastTrackPoint = null; // último ponto aceito no trajeto
let trackingSince = null;
let pendingCenter = null;
let saveTimer = null;
let suggestTimer = null;
let lastSuggestion = null;

// ---------- Mapa ----------
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView(DEFAULT_CENTER, 15);
// Mapa padrão do OpenStreetMap (não exige chave). Tons suavizados via CSS para as ruas coloridas se destacarem.
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);

const renderer = L.canvas({ tolerance: 10 });
const streetsLayer = L.layerGroup().addTo(map);
const areaCircle = L.circle(DEFAULT_CENTER, {
  radius: 500, color: '#1f2933', weight: 1.5, dashArray: '6 6', fill: true, fillOpacity: 0.04, interactive: false,
});
const centerMarker = L.circleMarker(DEFAULT_CENTER, {
  radius: 7, color: '#1f2933', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false,
});
const trackLine = L.polyline([], { color: COLORS.track, weight: 2, opacity: 0.9, renderer, interactive: false }).addTo(map);
const suggestionLine = L.polyline([], {
  color: COLORS.next, weight: 5, dashArray: '2 10', lineCap: 'round', renderer, interactive: false,
}).addTo(map);
const accuracyCircle = L.circle(DEFAULT_CENTER, {
  radius: 10, color: COLORS.track, weight: 1, fillOpacity: 0.12, interactive: false,
});
const posMarker = L.marker(DEFAULT_CENTER, {
  icon: L.divIcon({ className: '', html: '<div class="pos-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  interactive: false,
  keyboard: false,
});

map.on('dragstart', () => setFollow(false));
map.on('click', (e) => onMapClick([e.latlng.lat, e.latlng.lng], false));
map.on('contextmenu', (e) => onMapClick([e.latlng.lat, e.latlng.lng], true));

// ---------- Utilidades de UI ----------
let toastTimer;
function toast(msg, ms = 2800) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function setLoading(text) {
  $('#loading').hidden = !text;
  if (text) $('#loading-text').textContent = text;
  syncLayout();
}

function syncLayout() {
  requestAnimationFrame(() => {
    const root = document.documentElement.style;
    root.setProperty('--panel-h', `${$('#panel').offsetHeight}px`);
    root.setProperty('--top-h', `${$('#topbar').hidden ? 0 : $('#topbar').offsetHeight}px`);
  });
}
window.addEventListener('resize', syncLayout);

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function formatDuration(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

function setFollow(on) {
  follow = on;
  $('#btn-follow').classList.toggle('active', on && !!lastFix);
}

function currentPosition() {
  return lastFix ? lastFix.latlon : null;
}

// ---------- Configuração da busca ----------
function showSetup() {
  $('#view-setup').hidden = false;
  $('#view-active').hidden = true;
  $('#topbar').hidden = true;
  $('#btn-fit').hidden = true;
  $('#legend').hidden = true;
  syncLayout();
}

function setPendingCenter(latlon, label) {
  pendingCenter = latlon;
  const radius = Number($('#radius').value);
  areaCircle.setLatLng(latlon).setRadius(radius).addTo(map);
  centerMarker.setLatLng(latlon).addTo(map);
  map.fitBounds(areaCircle.getBounds(), { padding: [20, 20] });
  const hint = $('#center-hint');
  hint.textContent = `Centro definido ${label}. Toque em outro ponto do mapa para mudar.`;
  hint.classList.add('ok');
  $('#btn-start').disabled = false;
}

$('#radius').addEventListener('change', () => {
  if (pendingCenter) {
    areaCircle.setRadius(Number($('#radius').value));
    map.fitBounds(areaCircle.getBounds(), { padding: [20, 20] });
  }
});

$('#btn-use-location').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('Este navegador não oferece localização.');
  setLoading('Obtendo sua localização…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setLoading(null);
      const latlon = [pos.coords.latitude, pos.coords.longitude];
      updateFix(latlon, pos.coords.accuracy, Date.now());
      setPendingCenter(latlon, 'na sua localização');
    },
    (err) => {
      setLoading(null);
      toast(geoErrorMessage(err), 4500);
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
  );
});

$('#btn-start').addEventListener('click', async () => {
  if (!pendingCenter) return;
  const radius = Number($('#radius').value);
  const includePaths = $('#include-paths').checked;
  $('#btn-start').disabled = true;
  setLoading('Baixando as ruas da região (OpenStreetMap)…');
  try {
    const ways = await fetchStreets(pendingCenter, radius, includePaths, { onProgress: setLoading });
    search = {
      version: 1,
      petName: $('#pet-name').value.trim(),
      center: pendingCenter,
      radius,
      includePaths,
      coverRadius: 25,
      ways,
      covered: [],
      track: [],
      createdAt: Date.now(),
      elapsedMs: 0,
    };
    startSearch();
    saveNow();
    toast('Busca criada. Toque em “Rastrear” e comece a andar.');
  } catch (err) {
    console.error(err);
    toast(`Não consegui baixar as ruas: ${err.message}`, 5000);
  } finally {
    setLoading(null);
    $('#btn-start').disabled = false;
  }
});

// ---------- Busca ativa ----------
function startSearch() {
  net = new StreetNetwork(search.ways, search.center, search.radius);
  net.restoreCovered(search.covered);

  areaCircle.setLatLng(search.center).setRadius(search.radius).addTo(map);
  centerMarker.setLatLng(search.center).addTo(map);
  drawStreets();
  trackLine.setLatLngs(search.track.map(([lat, lon]) => [lat, lon]));
  const last = search.track[search.track.length - 1];
  lastTrackPoint = last ? { latlon: [last[0], last[1]], time: last[2] } : null;

  $('#view-setup').hidden = true;
  $('#view-active').hidden = false;
  $('#topbar').hidden = false;
  $('#btn-fit').hidden = false;
  $('#legend').hidden = false;
  $('#pet-title').textContent = search.petName ? `Procurando ${search.petName}` : 'Busca em andamento';
  $('#cover-radius').value = String(search.coverRadius);
  map.fitBounds(areaCircle.getBounds(), { padding: [10, 10] });
  updateStats();
  updateSuggestion();
  syncLayout();
}

function pieceStyle(covered) {
  const showCovered = $('#show-covered').checked;
  return covered
    ? { color: COLORS.covered, weight: 5, opacity: showCovered ? 0.85 : 0 }
    : { color: COLORS.pending, weight: 5, opacity: 0.9 };
}

function drawStreets() {
  streetsLayer.clearLayers();
  pieceLayers = net.pieces.map((piece) => {
    const layer = L.polyline(net.pieceLatLngs(piece), {
      ...pieceStyle(net.covered.has(piece.idx)),
      renderer,
      interactive: false,
      lineCap: 'butt',
    });
    streetsLayer.addLayer(layer);
    return layer;
  });
  // Trajeto e sugestão por cima das ruas.
  trackLine.bringToFront();
  suggestionLine.bringToFront();
}

function restylePieces(indices) {
  for (const idx of indices) pieceLayers[idx].setStyle(pieceStyle(net.covered.has(idx)));
}

function updateStats() {
  const pct = Math.floor(net.progress * 100);
  $('#stat-percent').textContent = `${pct}%`;
  $('#progress-fill').style.width = `${net.progress * 100}%`;
  $('#stat-km').textContent = `${formatDistance(net.coveredLength)} de ${formatDistance(net.totalLength)}`;
  const elapsed = search.elapsedMs + (trackingSince ? Date.now() - trackingSince : 0);
  $('#stat-time').textContent = formatDuration(elapsed);
}

function scheduleSuggestion() {
  if (suggestTimer) return;
  suggestTimer = setTimeout(() => {
    suggestTimer = null;
    updateSuggestion();
  }, 1500);
}

function updateSuggestion() {
  const box = $('#next-box');
  if (!net) return;
  if (net.covered.size >= net.pieces.length) {
    lastSuggestion = null;
    suggestionLine.setLatLngs([]);
    box.classList.add('done');
    box.innerHTML = '🎉 <b>Todas as ruas da área foram percorridas!</b><br>Use “⋯ → Ampliar área” para continuar procurando.';
    return;
  }
  box.classList.remove('done');
  const from = currentPosition();
  if (!from) {
    suggestionLine.setLatLngs([]);
    box.innerHTML = 'Toque em <b>▶ Rastrear</b> para registrar por onde você passa e receber sugestões de ruas novas.';
    return;
  }
  const s = net.suggestNext(from);
  lastSuggestion = s;
  if (!s) return;
  suggestionLine.setLatLngs(s.path);
  const name = escapeHtml(StreetNetwork.streetLabel(s.piece));
  box.innerHTML = s.distance < 30
    ? `Você está numa rua ainda não procurada: <b>${name}</b>. Siga por ela.`
    : `Próxima rua não procurada: <b>${name}</b> · ${formatDistance(s.distance)} pelo caminho tracejado`;
}

$('#next-box').addEventListener('click', () => {
  if (!lastSuggestion) return;
  setFollow(false);
  map.fitBounds(L.latLngBounds(lastSuggestion.path), { padding: [60, 60], maxZoom: 18 });
});

// ---------- Movimento ----------
function updateFix(latlon, accuracy, time) {
  lastFix = { latlon, accuracy, time };
  posMarker.setLatLng(latlon).addTo(map);
  accuracyCircle.setLatLng(latlon).setRadius(accuracy || 0).addTo(map);
  setFollow(follow);
  if (follow && net) map.panTo(latlon, { animate: true });
}

/** Registra uma posição aceita: marca ruas, cresce o trajeto, atualiza tudo. */
function recordMove(latlon, time) {
  // Só interpola a partir do ponto anterior se ele for recente (evita "pintar" ruas após pausas longas).
  const from = lastTrackPoint && time - lastTrackPoint.time < 120000 ? lastTrackPoint.latlon : null;
  const newly = net.walk(from, latlon, search.coverRadius);
  if (newly.length) restylePieces(newly);

  if (!lastTrackPoint || haversine(lastTrackPoint.latlon, latlon) >= MIN_STEP) {
    const p = [round6(latlon[0]), round6(latlon[1]), time];
    search.track.push(p);
    trackLine.addLatLng([p[0], p[1]]);
    lastTrackPoint = { latlon, time };
  }
  updateStats();
  scheduleSuggestion();
  scheduleSave();
}

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

function setGpsStatus(kind, text) {
  const el = $('#gps-status');
  el.className = `gps ${kind}`;
  el.textContent = text;
}

function onPosition(pos) {
  if ($('#simulate').checked) return;
  const latlon = [pos.coords.latitude, pos.coords.longitude];
  const acc = pos.coords.accuracy;
  const time = pos.timestamp || Date.now();
  updateFix(latlon, acc, time);

  if (acc > MAX_ACCURACY) {
    setGpsStatus('weak', `Sinal fraco ±${Math.round(acc)} m`);
    return;
  }
  if (lastTrackPoint) {
    const dt = Math.max(1, (time - lastTrackPoint.time) / 1000);
    if (haversine(lastTrackPoint.latlon, latlon) / dt > MAX_SPEED) {
      setGpsStatus('weak', 'Salto de GPS ignorado');
      return;
    }
  }
  setGpsStatus('good', `GPS ±${Math.round(acc)} m`);
  recordMove(latlon, time);
}

function geoErrorMessage(err) {
  if (err.code === 1) return 'Permissão de localização negada. Libere a localização para este site nas configurações do navegador.';
  if (err.code === 3) return 'O GPS demorou para responder. Tente em um local mais aberto.';
  return 'Não foi possível obter a localização.';
}

function startTracking() {
  if (tracking) return;
  tracking = true;
  trackingSince = Date.now();
  $('#btn-track').textContent = '⏸ Pausar';
  $('#btn-track').classList.add('tracking');
  setFollow(true);
  if ($('#simulate').checked) {
    setGpsStatus('sim', 'Simulação');
  } else if (navigator.geolocation) {
    setGpsStatus('weak', 'Buscando GPS…');
    watchId = navigator.geolocation.watchPosition(onPosition, (err) => {
      setGpsStatus('weak', 'Sem GPS');
      toast(geoErrorMessage(err), 4500);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  } else {
    toast('Este navegador não oferece localização. Use o modo simulação.');
  }
  requestWakeLock();
  updateSuggestion();
}

function stopTracking() {
  if (!tracking) return;
  tracking = false;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  search.elapsedMs += Date.now() - trackingSince;
  trackingSince = null;
  $('#btn-track').textContent = '▶ Rastrear';
  $('#btn-track').classList.remove('tracking');
  setGpsStatus('off', 'GPS parado');
  releaseWakeLock();
  updateStats();
  saveNow();
}

$('#btn-track').addEventListener('click', () => (tracking ? stopTracking() : startTracking()));

$('#simulate').addEventListener('change', (e) => {
  if (tracking) setGpsStatus(e.target.checked ? 'sim' : 'weak', e.target.checked ? 'Simulação' : 'Buscando GPS…');
  if (e.target.checked) {
    toast(tracking ? 'Toque no mapa para “andar” até o ponto.' : 'Toque em “Rastrear” e depois no mapa para “andar”.', 4000);
  }
  if (tracking && !e.target.checked && watchId === null) {
    stopTracking();
    startTracking();
  }
});

// Mantém a tela ligada durante o rastreamento (o GPS do navegador para com a tela apagada).
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    /* não suportado ou negado: segue sem */
  }
}
function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && tracking) requestWakeLock();
  if (document.visibilityState === 'hidden') saveNow();
});
window.addEventListener('pagehide', saveNow);

setInterval(() => {
  if (net && tracking) updateStats();
}, 30000);

// ---------- Cliques no mapa ----------
function onMapClick(latlon, isLongPress) {
  if (!net) {
    setPendingCenter(latlon, 'no ponto tocado');
    return;
  }
  if ($('#simulate').checked && tracking && !isLongPress) {
    simulateWalkTo(latlon);
    return;
  }
  const piece = net.nearestPiece(latlon, 30);
  if (!piece) return;
  openStreetPopup(piece, latlon);
}

/** Simulação: anda em linha reta até o ponto tocado, em passos de ~8 m. */
function simulateWalkTo(target) {
  const start = currentPosition();
  if (!start) {
    updateFix(target, 5, Date.now());
    recordMove(target, Date.now());
    return;
  }
  const d = haversine(start, target);
  const steps = Math.max(1, Math.round(d / 8));
  let i = 1;
  const tick = () => {
    const t = i / steps;
    const p = [start[0] + (target[0] - start[0]) * t, start[1] + (target[1] - start[1]) * t];
    const now = Date.now();
    updateFix(p, 5, now);
    recordMove(p, now);
    if (++i <= steps && $('#simulate').checked && tracking) setTimeout(tick, 40);
  };
  tick();
}

function openStreetPopup(piece, latlon) {
  const wayPieces = net.pieces.filter((p) => p.wayId === piece.wayId);
  const coveredLen = wayPieces.reduce((s, p) => s + (net.covered.has(p.idx) ? p.len : 0), 0);
  const totalLen = wayPieces.reduce((s, p) => s + p.len, 0);
  const allCovered = coveredLen >= totalLen - 0.01;
  const div = document.createElement('div');
  div.innerHTML = `<b>${escapeHtml(StreetNetwork.streetLabel(piece))}</b><br>
    Este trecho: ${formatDistance(coveredLen)} de ${formatDistance(totalLen)} procurados`;
  const btn = document.createElement('button');
  btn.textContent = allCovered ? 'Marcar trecho como pendente' : '✓ Marcar trecho como procurado';
  btn.addEventListener('click', () => {
    const changed = wayPieces.filter((p) => net.setCovered(p.idx, !allCovered)).map((p) => p.idx);
    restylePieces(changed);
    map.closePopup();
    updateStats();
    updateSuggestion();
    saveNow();
  });
  div.appendChild(btn);
  L.popup({ maxWidth: 260 }).setLatLng(latlon).setContent(div).openOn(map);
}

// ---------- Lista de ruas ----------
function renderList() {
  const ref = currentPosition() || search.center;
  const summary = net.streetSummary(ref);
  const pending = summary.filter((s) => s.pending.length > 0).sort((a, b) => a.nearest - b.nearest);
  const done = summary.filter((s) => s.pending.length === 0).sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

  $('#list-count').textContent = `(${pending.length})`;
  $('#done-count').textContent = String(done.length);
  fillList($('#list-pending'), pending, true);
  fillList($('#list-done'), done, false);
}

function fillList(ul, streets, isPending) {
  ul.replaceChildren();
  if (isPending && streets.length === 0) {
    const li = document.createElement('li');
    li.textContent = '🎉 Nenhuma rua pendente nesta área.';
    ul.appendChild(li);
    return;
  }
  for (const s of streets) {
    const li = document.createElement('li');
    const pct = Math.round((s.covered / s.total) * 100);
    li.innerHTML = `
      <span class="st-name">${escapeHtml(s.label)}</span>
      <span class="st-dist">${isPending ? `a ${formatDistance(s.nearest)}` : '✓'}</span>
      <div class="st-bar"><div style="width:${pct}%"></div></div>
      <span class="st-meta">${isPending ? `Falta ${formatDistance(s.remaining)} de ${formatDistance(s.total)}` : `${formatDistance(s.total)} procurados`}</span>`;
    li.addEventListener('click', () => focusStreet(s));
    ul.appendChild(li);
  }
}

function focusStreet(s) {
  const indices = s.pending.length ? s.pending : net.pieces.filter((p) => StreetNetwork.streetLabel(p) === s.label).map((p) => p.idx);
  const bounds = L.latLngBounds(indices.flatMap((i) => net.pieceLatLngs(net.pieces[i])));
  $('#list-drawer').hidden = true;
  setFollow(false);
  map.fitBounds(bounds, { padding: [50, 50], maxZoom: 18 });
  // Pisca os trechos da rua para facilitar a localização.
  const highlight = L.layerGroup(
    indices.map((i) => L.polyline(net.pieceLatLngs(net.pieces[i]), { color: '#ffb224', weight: 11, opacity: 0.8, renderer, interactive: false })),
  ).addTo(map);
  setTimeout(() => map.removeLayer(highlight), 2500);
}

$('#btn-list').addEventListener('click', () => {
  renderList();
  $('#list-drawer').hidden = false;
});
$('#btn-close-list').addEventListener('click', () => {
  $('#list-drawer').hidden = true;
});

// ---------- Menu ----------
$('#btn-menu').addEventListener('click', () => {
  const menu = $('#menu');
  menu.hidden = !menu.hidden;
  $('#btn-menu').setAttribute('aria-expanded', String(!menu.hidden));
  syncLayout();
});

$('#cover-radius').addEventListener('change', (e) => {
  search.coverRadius = Number(e.target.value);
  saveNow();
});

$('#show-covered').addEventListener('change', () => restylePieces(net.pieces.map((p) => p.idx)));

$('#btn-follow').addEventListener('click', () => {
  if (!lastFix) return toast(net ? 'Toque em “Rastrear” para usar sua localização.' : 'Use “Minha localização” para achar você no mapa.');
  setFollow(true);
  map.setView(lastFix.latlon, Math.max(map.getZoom(), 17));
});

$('#btn-fit').addEventListener('click', () => {
  setFollow(false);
  map.fitBounds(areaCircle.getBounds(), { padding: [10, 10] });
});

$('#btn-expand').addEventListener('click', async () => {
  const newRadius = search.radius + 500;
  if (!confirm(`Ampliar a área de busca para um raio de ${formatDistance(newRadius)}? As ruas já procuradas continuam marcadas.`)) return;
  $('#btn-expand').disabled = true;
  setLoading('Baixando ruas da área ampliada…');
  try {
    const ways = await fetchStreets(search.center, newRadius, search.includePaths, { onProgress: setLoading });
    search.covered = net.coveredIds();
    search.ways = ways;
    search.radius = newRadius;
    startSearch();
    saveNow();
    toast(`Área ampliada para ${formatDistance(newRadius)} de raio.`);
  } catch (err) {
    toast(`Não consegui ampliar: ${err.message}`, 5000);
  } finally {
    setLoading(null);
    $('#btn-expand').disabled = false;
  }
});

$('#btn-end').addEventListener('click', () => {
  const name = search.petName || 'o animal';
  if (!confirm(`Finalizar a busca por ${name}? O registro das ruas procuradas será apagado deste aparelho.`)) return;
  stopTracking();
  clearSearch();
  search = null;
  net = null;
  pieceLayers = [];
  streetsLayer.clearLayers();
  trackLine.setLatLngs([]);
  suggestionLine.setLatLngs([]);
  lastTrackPoint = null;
  pendingCenter = null;
  $('#menu').hidden = true;
  $('#btn-start').disabled = true;
  $('#center-hint').textContent = 'Centro da busca: toque no mapa onde o animal sumiu, ou use sua localização.';
  $('#center-hint').classList.remove('ok');
  map.removeLayer(areaCircle);
  map.removeLayer(centerMarker);
  showSetup();
});

// ---------- Persistência ----------
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!search || !net) return;
  search.covered = net.coveredIds();
  if (!saveSearch(search)) toast('Atenção: o armazenamento do navegador está cheio.');
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, 5000);
}

// ---------- Início ----------
function init() {
  const saved = loadSearch();
  if (saved && saved.ways && saved.center) {
    search = saved;
    startSearch();
    toast('Busca anterior retomada. Toque em “Rastrear” para continuar.');
  } else {
    showSetup();
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  // Expõe estado para depuração no console.
  window.buscaPet = { get net() { return net; }, get search() { return search; }, map };
}

init();
