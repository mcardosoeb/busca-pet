// Busca as ruas da região no OpenStreetMap via Overpass API.

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// Vias onde dá para andar procurando um animal.
const STREET_TYPES = [
  'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
  'unclassified', 'residential', 'living_street', 'pedestrian', 'service', 'road',
];
const PATH_TYPES = ['footway', 'path', 'steps', 'track', 'cycleway', 'bridleway'];

export const HIGHWAY_LABELS = {
  primary: 'avenida', primary_link: 'acesso', secondary: 'avenida', secondary_link: 'acesso',
  tertiary: 'rua', tertiary_link: 'acesso', unclassified: 'rua', residential: 'rua',
  living_street: 'rua', pedestrian: 'calçadão', service: 'via de serviço', road: 'rua',
  footway: 'caminho', path: 'trilha', steps: 'escadaria', track: 'estrada de terra',
  cycleway: 'ciclovia', bridleway: 'trilha',
};

export function buildQuery([lat, lon], radius, includePaths) {
  const types = includePaths ? STREET_TYPES.concat(PATH_TYPES) : STREET_TYPES;
  const r = Math.round(radius);
  return `[out:json][timeout:60];
way(around:${r},${lat},${lon})["highway"~"^(${types.join('|')})$"]
  ["access"!~"^(private|no)$"]
  ["service"!~"^(parking_aisle|driveway|drive-through)$"]
  ["footway"!~"^(sidewalk|crossing)$"]
  ["area"!="yes"];
(._;>;);
out body;`;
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
    const coords = [];
    const nodeIds = [];
    for (const id of el.nodes) {
      const c = nodes.get(id);
      if (!c) continue;
      coords.push([round6(c[0]), round6(c[1])]);
      nodeIds.push(id);
    }
    if (coords.length < 2) continue;
    const tags = el.tags || {};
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

export async function fetchStreets(center, radius, includePaths, { signal } = {}) {
  const query = buildQuery(center, radius, includePaths);
  let lastError;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: new URLSearchParams({ data: query }),
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} em ${new URL(url).host}`);
      const ways = parseOverpass(await res.json());
      if (ways.length === 0) throw new Error('Nenhuma rua encontrada nessa região.');
      return ways;
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      lastError = err;
    }
  }
  throw lastError || new Error('Falha ao buscar ruas.');
}
