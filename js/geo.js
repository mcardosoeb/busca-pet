// Funções geométricas básicas. Coordenadas como [lat, lon]; distâncias em metros.

const EARTH_RADIUS = 6371000;
const DEG = Math.PI / 180;

export function haversine(a, b) {
  const dLat = (b[0] - a[0]) * DEG;
  const dLon = (b[1] - a[1]) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * DEG) * Math.cos(b[0] * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Projeção equiretangular local em torno de um ponto de referência.
 * Precisa o suficiente para áreas de alguns quilômetros e muito mais barata que haversine.
 */
export function makeProjector([lat0, lon0]) {
  const ky = EARTH_RADIUS * DEG;
  const kx = ky * Math.cos(lat0 * DEG);
  return {
    toXY: ([lat, lon]) => [(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: ([x, y]) => [lat0 + y / ky, lon0 + x / kx],
  };
}

export function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Distância do ponto p ao segmento ab (tudo em XY). */
export function pointSegDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function lerp(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function formatDistance(m) {
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',')} km`;
}
