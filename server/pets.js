// Mural público de pets perdidos: cadastro, avistamentos ("vi aqui") e "encontrado".

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { sendJson, readBody, isNum, httpError, clientIp, rateLimiter } from './util.js';

const MAX_BODY = 3 * 1024 * 1024; // inclui a foto (já reduzida no aparelho)
const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;
const MAX_SIGHTINGS = 50;
const LIST_MAX_AGE = 120 * 24 * 3600 * 1000; // some do mural após 4 meses sem novidades
const FOUND_KEEP = 30 * 24 * 3600 * 1000; // encontrados ficam guardados mais 30 dias
const SPECIES = ['cachorro', 'gato', 'outro'];

const newId = (bytes = 9) => randomBytes(bytes).toString('base64url');
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

function validPoint(p) {
  return p && isNum(p.lat) && isNum(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
}

function distanceKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Momento informado pelo usuário, limitado a um intervalo plausível. */
function seenAt(v) {
  const now = Date.now();
  const t = isNum(v) ? v : now;
  return Math.min(now, Math.max(now - 365 * 24 * 3600 * 1000, t));
}

export function createPetsModule(dataDir) {
  const file = path.join(dataDir, 'pets.json');
  const photoDir = path.join(dataDir, 'photos');
  /** @type {Map<string, any>} */
  const pets = new Map();
  let dirty = false;
  const limitCreate = rateLimiter(6, 3600 * 1000);
  const limitSighting = rateLimiter(40, 3600 * 1000);

  async function load() {
    try {
      for (const p of JSON.parse(await readFile(file, 'utf8'))) pets.set(p.id, p);
      console.log(`${pets.size} pet(s) carregado(s)`);
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('Falha ao ler pets', err);
    }
  }

  async function persist() {
    if (!dirty) return;
    dirty = false;
    const now = Date.now();
    for (const [id, p] of pets) {
      const old = p.status === 'found' ? now - p.foundAt > FOUND_KEEP : now - p.updatedAt > LIST_MAX_AGE * 2;
      if (old) {
        pets.delete(id);
        if (p.hasPhoto) unlink(path.join(photoDir, `${id}.jpg`)).catch(() => {});
      }
    }
    try {
      await mkdir(dataDir, { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify([...pets.values()]));
      await rename(`${file}.tmp`, file);
    } catch (err) {
      dirty = true;
      console.error('Falha ao salvar pets', err);
    }
  }
  setInterval(persist, 10000).unref();

  function publicPet(p, from) {
    return {
      id: p.id,
      name: p.name,
      species: p.species,
      description: p.description,
      contact: p.contact,
      hasPhoto: p.hasPhoto,
      status: p.status,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      foundAt: p.foundAt || null,
      lastSeen: p.lastSeen,
      sightings: p.sightings.slice(-20),
      searchCode: p.searchCode || null,
      distanceKm: from ? Math.round(distanceKm(from, p.lastSeen) * 10) / 10 : null,
    };
  }

  function getPet(id) {
    const p = pets.get(id);
    if (!p) throw httpError(404, 'Pet não encontrado no mural.');
    return p;
  }

  function checkOwner(p, token) {
    const a = Buffer.from(String(token || ''));
    const b = Buffer.from(p.ownerToken);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw httpError(403, 'Só quem cadastrou pode fazer isso.');
  }

  async function savePhoto(id, dataUrl) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) throw httpError(400, 'Foto inválida');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > MAX_PHOTO_BYTES) throw httpError(413, 'Foto grande demais');
    if (buf[0] !== 0xff || buf[1] !== 0xd8) throw httpError(400, 'A foto precisa ser JPEG');
    await mkdir(photoDir, { recursive: true });
    await writeFile(path.join(photoDir, `${id}.jpg`), buf);
  }

  async function handle(req, res, parts) {
    const [, , id, action] = parts;
    const url = new URL(req.url, 'http://x');

    // GET /api/pets?lat=&lon=&km=  -> pets perdidos perto do ponto
    if (!id && req.method === 'GET') {
      const lat = Number(url.searchParams.get('lat'));
      const lon = Number(url.searchParams.get('lon'));
      const km = Math.min(300, Math.max(1, Number(url.searchParams.get('km')) || 50));
      const from = Number.isFinite(lat) && Number.isFinite(lon) && url.searchParams.has('lat') ? { lat, lon } : null;
      const now = Date.now();
      const list = [...pets.values()]
        .filter((p) => p.status === 'lost' && now - p.updatedAt < LIST_MAX_AGE)
        .map((p) => publicPet(p, from))
        .filter((p) => !from || p.distanceKm <= km)
        .sort((a, b) => (from ? a.distanceKm - b.distanceKm : b.lastSeen.at - a.lastSeen.at))
        .slice(0, 200);
      return sendJson(res, 200, { pets: list });
    }

    // POST /api/pets  -> cadastra pet perdido
    if (!id && req.method === 'POST') {
      limitCreate(clientIp(req));
      const b = await readBody(req, MAX_BODY);
      const name = text(b.name, 40);
      if (!name) throw httpError(400, 'Informe o nome do animal.');
      if (!validPoint(b.lastSeen)) throw httpError(400, 'Informe onde ele foi visto por último.');
      const pid = newId();
      const now = Date.now();
      const pet = {
        id: pid,
        ownerToken: newId(24),
        name,
        species: SPECIES.includes(b.species) ? b.species : 'outro',
        description: text(b.description, 600),
        contact: text(b.contact, 80),
        hasPhoto: false,
        status: 'lost',
        createdAt: now,
        updatedAt: now,
        lastSeen: { lat: b.lastSeen.lat, lon: b.lastSeen.lon, at: seenAt(b.lastSeen.at), note: text(b.lastSeen.note, 200) },
        sightings: [],
        searchCode: /^[a-z0-9]{4,16}$/.test(b.searchCode || '') ? b.searchCode : null,
      };
      if (b.photo) {
        await savePhoto(pid, b.photo);
        pet.hasPhoto = true;
      }
      pets.set(pid, pet);
      dirty = true;
      return sendJson(res, 201, { pet: publicPet(pet), ownerToken: pet.ownerToken });
    }

    const pet = getPet(id);

    // GET /api/pets/:id
    if (!action && req.method === 'GET') return sendJson(res, 200, { pet: publicPet(pet) });

    // GET /api/pets/:id/photo
    if (action === 'photo' && req.method === 'GET') {
      if (!pet.hasPhoto) throw httpError(404, 'Sem foto');
      const buf = await readFile(path.join(photoDir, `${pet.id}.jpg`));
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(buf);
    }

    // POST /api/pets/:id/sightings  -> "vi este animal aqui"
    if (action === 'sightings' && req.method === 'POST') {
      limitSighting(clientIp(req));
      if (pet.status !== 'lost') throw httpError(409, 'Este animal já foi encontrado.');
      const b = await readBody(req, 8 * 1024);
      if (!validPoint(b)) throw httpError(400, 'Informe onde você viu o animal.');
      const s = { lat: b.lat, lon: b.lon, at: seenAt(b.at), note: text(b.note, 200), by: text(b.by, 30), reportedAt: Date.now() };
      pet.sightings.push(s);
      if (pet.sightings.length > MAX_SIGHTINGS) pet.sightings.shift();
      if (s.at >= pet.lastSeen.at) pet.lastSeen = { lat: s.lat, lon: s.lon, at: s.at, note: s.note };
      pet.updatedAt = Date.now();
      dirty = true;
      return sendJson(res, 201, { pet: publicPet(pet) });
    }

    // POST /api/pets/:id/found  -> só quem cadastrou
    if (action === 'found' && req.method === 'POST') {
      const b = await readBody(req, 8 * 1024);
      checkOwner(pet, b.ownerToken);
      pet.status = b.found === false ? 'lost' : 'found';
      pet.foundAt = pet.status === 'found' ? Date.now() : null;
      pet.updatedAt = Date.now();
      dirty = true;
      return sendJson(res, 200, { pet: publicPet(pet) });
    }

    throw httpError(404, 'Rota desconhecida');
  }

  return { load, persist, handle };
}
