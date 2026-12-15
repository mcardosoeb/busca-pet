// Servidor da busca compartilhada do Busca Pet.
// - Guarda cada busca (ruas, trechos procurados, participantes, trajetos).
// - Envia as mudanças em tempo real para quem está na busca (Server-Sent Events).
// - Também serve os arquivos do app, então o mesmo endereço funciona como site.
// Sem dependências: Node 20+.

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 8787;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'searches.json');
const EXPIRE_MS = 21 * 24 * 3600 * 1000; // buscas paradas há 3 semanas são apagadas
const MAX_CREATE_BODY = 15 * 1024 * 1024;
const MAX_UPDATE_BODY = 256 * 1024;
const MAX_TRACK_POINTS = 30000;
const MAX_PARTICIPANTS = 30;
const COLORS = ['#f76b15', '#8e4ec6', '#12a594', '#d6409f', '#ffb224', '#3e63dd', '#a18072', '#0090ff'];

/** @type {Map<string, any>} */
const searches = new Map();
/** code -> Set<{res, pid}> */
const streams = new Map();
let dirty = false;

// ---------- Persistência ----------
async function load() {
  try {
    const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
    for (const s of data) searches.set(s.code, s);
    console.log(`${searches.size} busca(s) carregada(s) de ${DATA_FILE}`);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Falha ao ler dados', err);
  }
}

async function persist() {
  if (!dirty) return;
  dirty = false;
  const now = Date.now();
  for (const [code, s] of searches) if (now - s.updatedAt > EXPIRE_MS) searches.delete(code);
  try {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    await writeFile(tmp, JSON.stringify([...searches.values()]));
    await rename(tmp, DATA_FILE);
  } catch (err) {
    dirty = true;
    console.error('Falha ao salvar dados', err);
  }
}
setInterval(persist, 10000).unref();
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await persist();
    process.exit(0);
  });
}

// ---------- Utilidades ----------
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function newCode(len = 8) {
  const bytes = randomBytes(len);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Dados grandes demais'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('JSON inválido'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const cleanName = (n) => String(n || '').trim().slice(0, 30) || 'Ajudante';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function validWays(ways) {
  return Array.isArray(ways) && ways.length > 0 && ways.every(
    (w) => w && Array.isArray(w.coords) && Array.isArray(w.nodeIds) && w.coords.length === w.nodeIds.length,
  );
}

function publicParticipant(p) {
  return { id: p.id, name: p.name, color: p.color, pos: p.pos, tracking: p.tracking, seenAt: p.seenAt };
}

function snapshot(s) {
  return {
    code: s.code,
    petName: s.petName,
    center: s.center,
    radius: s.radius,
    includePaths: s.includePaths,
    coverRadius: s.coverRadius,
    ways: s.ways,
    areaVersion: s.areaVersion,
    covered: Object.keys(s.covered),
    participants: Object.values(s.participants).map(publicParticipant),
    tracks: Object.fromEntries(Object.values(s.participants).map((p) => [p.id, p.track])),
  };
}

function addParticipant(s, name) {
  const list = Object.values(s.participants);
  if (list.length >= MAX_PARTICIPANTS) throw Object.assign(new Error('Busca cheia'), { status: 409 });
  const p = {
    id: newCode(12),
    name: cleanName(name),
    color: COLORS[list.length % COLORS.length],
    pos: null,
    tracking: false,
    seenAt: Date.now(),
    track: [],
  };
  s.participants[p.id] = p;
  return p;
}

function broadcast(code, event) {
  const set = streams.get(code);
  if (!set) return;
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of set) client.res.write(data);
}

function getSearch(code) {
  const s = searches.get(code);
  if (!s) throw Object.assign(new Error('Busca não encontrada (o link pode ter expirado).'), { status: 404 });
  return s;
}

function getParticipant(s, pid) {
  const p = s.participants[pid];
  if (!p) throw Object.assign(new Error('Participante desconhecido'), { status: 403 });
  return p;
}

// ---------- API ----------
async function handleApi(req, res, parts) {
  // POST /api/searches  -> cria busca compartilhada
  if (parts.length === 2 && req.method === 'POST') {
    const body = await readBody(req, MAX_CREATE_BODY);
    const b = body.search || {};
    if (!Array.isArray(b.center) || !isNum(b.center[0]) || !isNum(b.center[1]) || !isNum(b.radius) || !validWays(b.ways)) {
      return sendJson(res, 400, { error: 'Dados da busca incompletos' });
    }
    let code;
    do code = newCode(); while (searches.has(code));
    const s = {
      code,
      petName: String(b.petName || '').slice(0, 40),
      center: b.center,
      radius: b.radius,
      includePaths: !!b.includePaths,
      coverRadius: isNum(b.coverRadius) ? b.coverRadius : 25,
      ways: b.ways,
      areaVersion: 1,
      covered: Object.fromEntries((b.covered || []).map((id) => [String(id), 1])),
      participants: {},
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const p = addParticipant(s, body.name);
    if (Array.isArray(b.track)) p.track = b.track.slice(-MAX_TRACK_POINTS).map(([lat, lon]) => [lat, lon]);
    searches.set(code, s);
    dirty = true;
    return sendJson(res, 201, { code, participant: publicParticipant(p) });
  }

  const code = parts[2];
  const s = getSearch(code);
  const action = parts[3];

  // GET /api/searches/:code -> estado completo
  if (!action && req.method === 'GET') return sendJson(res, 200, snapshot(s));

  // POST /api/searches/:code/join
  if (action === 'join' && req.method === 'POST') {
    const body = await readBody(req, MAX_UPDATE_BODY);
    const p = addParticipant(s, body.name);
    s.updatedAt = Date.now();
    dirty = true;
    broadcast(code, { type: 'join', participant: publicParticipant(p) });
    return sendJson(res, 201, { participant: publicParticipant(p), snapshot: snapshot(s) });
  }

  // GET /api/searches/:code/events?pid=  -> tempo real
  if (action === 'events' && req.method === 'GET') {
    const pid = new URL(req.url, 'http://x').searchParams.get('pid');
    getParticipant(s, pid);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    if (!streams.has(code)) streams.set(code, new Set());
    const client = { res, pid };
    streams.get(code).add(client);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => {
      clearInterval(ping);
      streams.get(code)?.delete(client);
    });
    return;
  }

  // POST /api/searches/:code/update -> posição, trechos marcados/desmarcados, trajeto
  if (action === 'update' && req.method === 'POST') {
    const body = await readBody(req, MAX_UPDATE_BODY);
    const p = getParticipant(s, body.pid);
    const changes = [];
    if (Array.isArray(body.changes)) {
      for (const [id, value] of body.changes) {
        const key = String(id);
        if (value) s.covered[key] = 1;
        else delete s.covered[key];
        changes.push([key, value ? 1 : 0]);
      }
    }
    const track = Array.isArray(body.track)
      ? body.track.filter((t) => Array.isArray(t) && isNum(t[0]) && isNum(t[1])).map(([lat, lon]) => [lat, lon])
      : [];
    if (track.length) {
      p.track.push(...track);
      if (p.track.length > MAX_TRACK_POINTS) p.track.splice(0, p.track.length - MAX_TRACK_POINTS);
    }
    if (body.pos && isNum(body.pos.lat) && isNum(body.pos.lon)) {
      p.pos = { lat: body.pos.lat, lon: body.pos.lon, acc: isNum(body.pos.acc) ? Math.round(body.pos.acc) : null, at: Date.now() };
    }
    if (typeof body.tracking === 'boolean') p.tracking = body.tracking;
    p.seenAt = Date.now();
    s.updatedAt = Date.now();
    dirty = true;
    broadcast(code, { type: 'update', by: publicParticipant(p), changes, track });
    return sendJson(res, 200, { ok: true });
  }

  // PUT /api/searches/:code/area -> área ampliada (novas ruas)
  if (action === 'area' && req.method === 'PUT') {
    const body = await readBody(req, MAX_CREATE_BODY);
    getParticipant(s, body.pid);
    if (!isNum(body.radius) || !validWays(body.ways)) return sendJson(res, 400, { error: 'Área inválida' });
    s.radius = body.radius;
    s.ways = body.ways;
    s.areaVersion += 1;
    s.updatedAt = Date.now();
    dirty = true;
    broadcast(code, { type: 'area', areaVersion: s.areaVersion });
    return sendJson(res, 200, { ok: true, areaVersion: s.areaVersion });
  }

  return sendJson(res, 404, { error: 'Rota desconhecida' });
}

// ---------- Arquivos do app ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon',
};
const PUBLIC = ['/index.html', '/manifest.webmanifest', '/sw.js', '/js/', '/css/', '/icons/', '/vendor/'];

async function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  if (!PUBLIC.some((p) => (p.endsWith('/') ? pathname.startsWith(p) : pathname === p))) {
    return sendJson(res, 404, { error: 'Não encontrado' });
  }
  const file = path.join(ROOT, path.normalize(pathname));
  if (!file.startsWith(ROOT + path.sep)) return sendJson(res, 403, { error: 'Proibido' });
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not file');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(await readFile(file));
  } catch {
    sendJson(res, 404, { error: 'Não encontrado' });
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (pathname.startsWith('/api/')) {
      cors(res);
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
      if (pathname === '/api/health') return sendJson(res, 200, { ok: true, searches: searches.size });
      const parts = pathname.split('/').filter(Boolean);
      if (parts[1] !== 'searches') return sendJson(res, 404, { error: 'Rota desconhecida' });
      return await handleApi(req, res, parts);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Método não permitido' });
    return await serveStatic(req, res, pathname);
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'Erro interno' });
    if (!err.status) console.error(err);
  }
});

await load();
server.listen(PORT, () => console.log(`Busca Pet ouvindo na porta ${PORT}`));
