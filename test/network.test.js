import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreetNetwork } from '../js/network.js';
import { parseOverpass, buildQuery } from '../js/osm.js';
import { makeProjector, haversine } from '../js/geo.js';

const CENTER = [-23.55, -46.63];
const proj = makeProjector(CENTER);

/**
 * Malha quadriculada: ruas horizontais "Rua H0..H4" e verticais "Rua V0..V4",
 * espaçadas de 100 m, de -200 m a +200 m, com nós compartilhados nos cruzamentos.
 */
function gridWays() {
  const coords = [-200, -100, 0, 100, 200];
  const nodeId = (i, j) => 1000 + i * 10 + j; // i = coluna (x), j = linha (y)
  const ways = [];
  coords.forEach((y, j) => {
    ways.push({
      id: 1 + j, name: `Rua H${j}`, highway: 'residential',
      coords: coords.map((x) => proj.toLatLon([x, y])),
      nodeIds: coords.map((_, i) => nodeId(i, j)),
    });
  });
  coords.forEach((x, i) => {
    ways.push({
      id: 100 + i, name: `Rua V${i}`, highway: 'residential',
      coords: coords.map((y) => proj.toLatLon([x, y])),
      nodeIds: coords.map((_, j) => nodeId(i, j)),
    });
  });
  return ways;
}

function walkAlong(net, points, radius = 25) {
  let prev = null;
  for (const p of points) {
    net.walk(prev, p, radius);
    prev = p;
  }
}

function coveredOf(net, name) {
  const ps = net.pieces.filter((p) => p.name === name);
  return ps.filter((p) => net.covered.has(p.idx)).length / ps.length;
}

test('monta a malha com comprimento total correto', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  // 10 ruas de 400 m
  assert.ok(Math.abs(net.totalLength - 4000) < 1, `total = ${net.totalLength}`);
  assert.ok(net.pieces.every((p) => p.len <= 25.001));
  assert.equal(net.progress, 0);
});

test('recorta trechos fora do raio da busca', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 150);
  for (const p of net.pieces) assert.ok(Math.hypot(...p.mid) <= 150);
  assert.ok(net.totalLength < 4000);
});

test('andar por uma rua marca ela, mas não a paralela a 100 m', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  // Anda pela Rua H2 (y = 0) com pontos de GPS a cada ~40 m e 5 m de desvio.
  const pts = [];
  for (let x = -200; x <= 200; x += 40) pts.push(proj.toLatLon([x, 5]));
  pts.push(proj.toLatLon([200, 5]));
  walkAlong(net, pts);
  assert.equal(coveredOf(net, 'Rua H2'), 1);
  assert.equal(coveredOf(net, 'Rua H1'), 0);
  assert.equal(coveredOf(net, 'Rua H3'), 0);
  // Ruas transversais: só o comecinho junto ao cruzamento.
  assert.ok(coveredOf(net, 'Rua V2') < 0.2);
  assert.ok(net.progress > 0.1 && net.progress < 0.2);
});

test('salto longo de GPS não pinta as ruas no meio do caminho', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  walkAlong(net, [proj.toLatLon([-200, 0]), proj.toLatLon([200, 0])]);
  assert.ok(coveredOf(net, 'Rua H2') < 0.3);
});

test('sugere o trecho pendente mais próximo pela malha', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  // Cobre tudo exceto a Rua V4 (x = 200).
  for (const p of net.pieces) if (p.name !== 'Rua V4') net.setCovered(p.idx, true);
  const here = proj.toLatLon([-200, 0]);
  const s = net.suggestNext(here);
  assert.equal(s.piece.name, 'Rua V4');
  // Pelo caminho: 400 m pela H2 até o cruzamento + meio trecho.
  assert.ok(Math.abs(s.distance - 412.5) < 2, `distância = ${s.distance}`);
  assert.ok(s.path.length >= 3);
});

test('na própria rua pendente a sugestão é seguir nela', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  const s = net.suggestNext(proj.toLatLon([10, 0]));
  assert.ok(s.distance < 30);
});

test('sem pendências não há sugestão', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  for (const p of net.pieces) net.setCovered(p.idx, true);
  assert.equal(net.suggestNext(CENTER), null);
  assert.ok(Math.abs(net.progress - 1) < 1e-9);
});

test('cobertura sobrevive a salvar/restaurar e a ampliar o raio', () => {
  const small = new StreetNetwork(gridWays(), CENTER, 150);
  walkAlong(small, [proj.toLatLon([-100, 0]), proj.toLatLon([0, 0]), proj.toLatLon([100, 0])]);
  const ids = small.coveredIds();
  assert.ok(ids.length > 0);
  const big = new StreetNetwork(gridWays(), CENTER, 10000);
  big.restoreCovered(ids);
  assert.equal(big.covered.size, ids.length);
  assert.ok(Math.abs(big.coveredLength - small.coveredLength) < 1e-6);
});

test('resumo por rua ordena pelo trecho pendente mais próximo', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  for (const p of net.pieces) if (p.name === 'Rua H2') net.setCovered(p.idx, true);
  const summary = net.streetSummary(proj.toLatLon([50, 195]));
  const h2 = summary.find((s) => s.label === 'Rua H2');
  assert.equal(h2.pending.length, 0);
  const pending = summary.filter((s) => s.pending.length).sort((a, b) => a.nearest - b.nearest);
  assert.equal(pending[0].label, 'Rua H4');
});

test('parseOverpass converte a resposta da API', () => {
  const ways = parseOverpass({
    elements: [
      { type: 'node', id: 1, lat: -23.5, lon: -46.6 },
      { type: 'node', id: 2, lat: -23.501, lon: -46.6 },
      { type: 'way', id: 9, nodes: [1, 2], tags: { highway: 'residential', name: 'Rua A' } },
      { type: 'way', id: 10, nodes: [1, 99], tags: { highway: 'residential' } },
    ],
  });
  assert.equal(ways.length, 1);
  assert.equal(ways[0].name, 'Rua A');
  assert.deepEqual(ways[0].nodeIds, [1, 2]);
  assert.ok(Math.abs(haversine(ways[0].coords[0], ways[0].coords[1]) - 111.2) < 1);
});

test('consulta do Overpass inclui caminhos só quando pedido', () => {
  assert.ok(!buildQuery(CENTER, 500, false).includes('footway|'));
  assert.ok(buildQuery(CENTER, 500, true).includes('footway'));
});

test('parseOverpass lê "out geom" e descarta calçadas e vias privadas', () => {
  const geom = (pts) => pts.map(([lat, lon]) => ({ lat, lon }));
  const ways = parseOverpass({
    elements: [
      { type: 'way', id: 1, nodes: [10, 11], geometry: geom([[-24.08, -54.25], [-24.081, -54.25]]), tags: { highway: 'residential', name: 'Rua B' } },
      { type: 'way', id: 2, nodes: [12, 13], geometry: geom([[-24.08, -54.26], [-24.081, -54.26]]), tags: { highway: 'footway', footway: 'sidewalk' } },
      { type: 'way', id: 3, nodes: [14, 15], geometry: geom([[-24.08, -54.27], [-24.081, -54.27]]), tags: { highway: 'service', access: 'private' } },
    ],
  });
  assert.deepEqual(ways.map((w) => w.id), [1]);
  assert.deepEqual(ways[0].nodeIds, [10, 11]);
  assert.deepEqual(ways[0].coords[0], [-24.08, -54.25]);
});

test('consulta usa retângulo que contém o círculo da busca', () => {
  const q = buildQuery([-24.08, -54.25], 1000, false);
  assert.match(q, /\(-24\.08898\d*,-54\.2598\d*,-24\.07101\d*,-54\.24016\d*\)/);
  assert.match(q, /out body geom/);
});

test('com outra pessoa por perto, sugere ruas longe dela', () => {
  const net = new StreetNetwork(gridWays(), CENTER, 10000);
  for (const p of net.pieces) if (p.name !== 'Rua V0' && p.name !== 'Rua V4') net.setCovered(p.idx, true);
  const here = proj.toLatLon([0, 0]);
  // Sozinho: as duas ficam a 200 m; com alguém na V0, vai para a V4.
  const mate = proj.toLatLon([-200, 0]);
  assert.equal(net.suggestNext(here, [mate]).piece.name, 'Rua V4');
  // Se só sobrou rua perto da outra pessoa, ainda sugere.
  for (const p of net.pieces) if (p.name === 'Rua V4') net.setCovered(p.idx, true);
  assert.equal(net.suggestNext(here, [mate]).piece.name, 'Rua V0');
});
