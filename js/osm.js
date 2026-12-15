// Busca as ruas da região no OpenStreetMap via Overpass API.

// Servidores públicos do Overpass. Eles ficam sobrecarregados com frequência (erros 429/504),
// então tentamos vários, em duas rodadas.
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const ROUNDS = 2;
const REQUEST_TIMEOUT = 35000; // ms por tentativa

// Vias onde dá para andar procurando um animal.
// "trunk" = rodovias/vias expressas; em cidades pequenas costumam ser as avenidas principais
// (ex.: uma BR atravessando o centro).
const STREET_TYPES = [
  'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
  'unclassified', 'residential', 'living_street', 'pedestrian', 'service', 'road',
];
const PATH_TYPES = ['footway', 'path', 'steps', 'track', 'cycleway', 'bridleway'];

export const HIGHWAY_LABELS = {
  trunk: 'avenida', trunk_link: 'acesso',
  primary: 'avenida', primary_link: 'acesso', secondary: 'avenida', secondary_link: 'acesso',
  tertiary: 'rua', tertiary_link: 'acesso', unclassified: 'rua', residential: 'rua',
  living_street: 'rua', pedestrian: 'calçadão', service: 'via de serviço', road: 'rua',
  footway: 'caminho', path: 'trilha', steps: 'escadaria', track: 'estrada de terra',
  cycleway: 'ciclovia', bridleway: 'trilha',
};

/** Retângulo [sul, oeste, norte, leste] que contém o círculo da busca. */
export function bboxAround([lat, lon], radius) {
  const dLat = radius / 111320;
  const dLon = radius / (111320 * Math.cos((lat * Math.PI) / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((v) => Math.round(v * 1e6) / 1e6);
}

/**
 * Consulta leve: filtro por retângulo (mais rápido que "around") e geometria embutida
 * nas vias ("out geom"), sem precisar baixar os nós separadamente.
 * Os demais filtros (acesso privado, calçadas etc.) são aplicados no aparelho.
 */
export function buildQuery(center, radius, includePaths) {
  const types = includePaths ? STREET_TYPES.concat(PATH_TYPES) : STREET_TYPES;
  const bbox = bboxAround(center, radius).join(',');
  return `[out:json][timeout:30];
way["highway"~"^(${types.join('|')})$"](${bbox});
out body geom qt;`;
}

function isExcluded(tags) {
  return (
    /^(private|no)$/.test(tags.access || '') ||
    /^(parking_aisle|driveway|drive-through)$/.test(tags.service || '') ||
    /^(sidewalk|crossing)$/.test(tags.footway || '') ||
    tags.area === 'yes'
  );
}

/** Converte a resposta do Overpass em uma lista compacta de vias. */
export function parseOverpass(json) {
  const nodes = new Map();
  for (const el of json.elements) {
    if (el.type === 'node') nodes.set(el.id, [el.lat, el.lon]);
  }
  const ways = [];
  for (const el of json.elements) {
    if (el.type !== 'way') continue;
    const tags = el.tags || {};
    if (isExcluded(tags)) continue;
    const coords = [];
    const nodeIds = [];
    el.nodes.forEach((id, i) => {
      // "out geom" traz a geometria na própria via; "out body" + nós, separada.
      const g = el.geometry && el.geometry[i];
      const c = g ? [g.lat, g.lon] : nodes.get(id);
      if (!c) return;
      coords.push([round6(c[0]), round6(c[1])]);
      nodeIds.push(id);
    });
    if (coords.length < 2) continue;
    ways.push({
      id: el.id,
      name: tags.name || tags.ref || '',
      highway: tags.highway,
      coords,
      nodeIds,
    });
  }
  return ways;
}

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Baixa as ruas tentando cada servidor (em até duas rodadas).
 * onProgress(texto) recebe mensagens para mostrar ao usuário.
 */
export async function fetchStreets(center, radius, includePaths, { onProgress } = {}) {
  const query = buildQuery(center, radius, includePaths);
  const failures = [];
  const total = ENDPOINTS.length * ROUNDS;
  let attempt = 0;
  for (let round = 0; round < ROUNDS; round++) {
    if (round > 0) {
      onProgress?.('Servidores ocupados. Tentando de novo em alguns segundos…');
      await sleep(4000);
    }
    for (const url of ENDPOINTS) {
      attempt++;
      const host = new URL(url).host;
      onProgress?.(`Baixando ruas (servidor ${attempt} de ${total})…`);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
      try {
        const res = await fetch(url, {
          method: 'POST',
          body: new URLSearchParams({ data: query }),
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json.remark && /runtime error|timed out/i.test(json.remark)) throw new Error('consulta expirou');
        const ways = parseOverpass(json);
        if (ways.length === 0) {
          throw Object.assign(new Error('Nenhuma rua encontrada nessa região.'), { final: true });
        }
        return ways;
      } catch (err) {
        if (err.final) throw err;
        failures.push(`${host}: ${err.name === 'AbortError' ? 'demorou demais' : err.message}`);
        console.warn('Overpass falhou', host, err);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const e = new Error('os servidores do OpenStreetMap estão ocupados agora. Tente de novo em 1 minuto ou escolha uma área menor.');
  e.details = failures;
  throw e;
}
