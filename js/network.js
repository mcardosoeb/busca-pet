// Malha de ruas dividida em trechos curtos, com índice espacial,
// registro de cobertura (por onde já passei) e rota até o trecho pendente mais próximo.

import { makeProjector, dist, pointSegDist, lerp } from './geo.js';
import { HIGHWAY_LABELS } from './osm.js';

const MAX_PIECE_LEN = 25; // metros: granularidade do "já procurado"
const CELL = 50; // metros: tamanho da célula do índice espacial

export class StreetNetwork {
  /**
   * @param {Array} ways  vias de parseOverpass()
   * @param {[number,number]} center
   * @param {number} radius  só trechos dentro desse raio entram na busca
   */
  constructor(ways, center, radius) {
    this.center = center;
    this.radius = radius;
    this.proj = makeProjector(center);
    this.pieces = [];
    this.byId = new Map();
    this.adj = new Map(); // nó -> índices de trechos
    this.nodeXY = new Map();
    this.grid = new Map();
    this.covered = new Set(); // índices de trechos cobertos
    this.totalLength = 0;
    this.coveredLength = 0;
    this.waysById = new Map();

    for (const way of ways) {
      this.waysById.set(way.id, way);
      this._addWay(way);
    }
  }

  _addWay(way) {
    const { toXY } = this.proj;
    const xy = way.coords.map(toXY);
    const centerXY = [0, 0];
    for (let i = 0; i < xy.length - 1; i++) {
      const a = xy[i];
      const b = xy[i + 1];
      const len = dist(a, b);
      if (len === 0) continue;
      const n = Math.max(1, Math.ceil(len / MAX_PIECE_LEN));
      for (let k = 0; k < n; k++) {
        const pa = lerp(a, b, k / n);
        const pb = lerp(a, b, (k + 1) / n);
        const mid = lerp(pa, pb, 0.5);
        if (dist(mid, centerXY) > this.radius) continue;
        const na = k === 0 ? String(way.nodeIds[i]) : `${way.id}:${i}:${k}`;
        const nb = k === n - 1 ? String(way.nodeIds[i + 1]) : `${way.id}:${i}:${k + 1}`;
        const piece = {
          idx: this.pieces.length,
          id: `${way.id}:${i}:${k}`,
          wayId: way.id,
          name: way.name,
          highway: way.highway,
          a: pa,
          b: pb,
          mid,
          len: len / n,
          na,
          nb,
        };
        this.pieces.push(piece);
        this.byId.set(piece.id, piece.idx);
        this.totalLength += piece.len;
        this._link(na, pa, piece.idx);
        this._link(nb, pb, piece.idx);
        this._index(piece);
      }
    }
  }

  _link(node, xy, idx) {
    if (!this.adj.has(node)) {
      this.adj.set(node, []);
      this.nodeXY.set(node, xy);
    }
    this.adj.get(node).push(idx);
  }

  _index(piece) {
    const x0 = Math.floor(Math.min(piece.a[0], piece.b[0]) / CELL);
    const x1 = Math.floor(Math.max(piece.a[0], piece.b[0]) / CELL);
    const y0 = Math.floor(Math.min(piece.a[1], piece.b[1]) / CELL);
    const y1 = Math.floor(Math.max(piece.a[1], piece.b[1]) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`;
        if (!this.grid.has(key)) this.grid.set(key, []);
        this.grid.get(key).push(piece.idx);
      }
    }
  }

  /** Índices de trechos cujas células tocam o círculo (p, r). Pode conter candidatos extras. */
  _candidates(p, r) {
    const out = new Set();
    const x0 = Math.floor((p[0] - r) / CELL);
    const x1 = Math.floor((p[0] + r) / CELL);
    const y0 = Math.floor((p[1] - r) / CELL);
    const y1 = Math.floor((p[1] + r) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const cell = this.grid.get(`${x},${y}`);
        if (cell) for (const i of cell) out.add(i);
      }
    }
    return out;
  }

  pieceLatLngs(piece) {
    return [this.proj.toLatLon(piece.a), this.proj.toLatLon(piece.b)];
  }

  get progress() {
    return this.totalLength === 0 ? 0 : this.coveredLength / this.totalLength;
  }

  setCovered(idx, value) {
    const has = this.covered.has(idx);
    if (value && !has) {
      this.covered.add(idx);
      this.coveredLength += this.pieces[idx].len;
      return true;
    }
    if (!value && has) {
      this.covered.delete(idx);
      this.coveredLength -= this.pieces[idx].len;
      return true;
    }
    return false;
  }

  coveredIds() {
    return [...this.covered].map((i) => this.pieces[i].id);
  }

  restoreCovered(ids) {
    for (const id of ids) {
      const idx = this.byId.get(id);
      if (idx !== undefined) this.setCovered(idx, true);
    }
  }

  /**
   * Registra um deslocamento de `from` até `to` (lat/lon; `from` pode ser null).
   * Um trecho conta como procurado quando seu ponto médio fica a até `coverRadius`
   * metros de algum ponto do trajeto. Retorna os índices recém-cobertos.
   */
  walk(from, to, coverRadius) {
    const { toXY } = this.proj;
    const b = toXY(to);
    const samples = [b];
    if (from) {
      const a = toXY(from);
      const d = dist(a, b);
      // Interpola trajetos curtos (falhas pontuais de GPS); saltos longos não contam.
      if (d > 0 && d <= 150) {
        const steps = Math.ceil(d / 5);
        for (let s = 0; s < steps; s++) samples.push(lerp(a, b, s / steps));
      }
    }
    const newly = [];
    for (const p of samples) {
      for (const idx of this._candidates(p, coverRadius)) {
        if (this.covered.has(idx)) continue;
        if (dist(this.pieces[idx].mid, p) <= coverRadius) {
          this.setCovered(idx, true);
          newly.push(idx);
        }
      }
    }
    return newly;
  }

  /** Trecho mais próximo de um ponto (lat/lon), até maxDist metros. */
  nearestPiece(latlon, maxDist = 60) {
    const p = this.proj.toXY(latlon);
    let best = null;
    let bestD = maxDist;
    for (const idx of this._candidates(p, maxDist)) {
      const piece = this.pieces[idx];
      const d = pointSegDist(p, piece.a, piece.b);
      if (d <= bestD) {
        bestD = d;
        best = piece;
      }
    }
    return best;
  }

  /**
   * Sugere o próximo destino: o trecho pendente mais próximo andando pelas ruas
   * (Dijkstra na malha). Retorna { path: [[lat,lon]...], distance, piece } ou null.
   */
  suggestNext(latlon, avoid = [], avoidRadius = 120) {
    if (this.covered.size >= this.pieces.length) return null;
    // Com outras pessoas na busca, evita mandar para ruas que estão bem ao lado delas.
    if (avoid.length) {
      const pts = avoid.map(this.proj.toXY);
      const near = (piece) => pts.some((q) => dist(q, piece.mid) < avoidRadius);
      const s = this._suggest(latlon, (piece) => !this.covered.has(piece.idx) && !near(piece));
      if (s) return s;
    }
    return this._suggest(latlon, (piece) => !this.covered.has(piece.idx));
  }

  _suggest(latlon, isTarget) {
    const { toXY, toLatLon } = this.proj;
    const p = toXY(latlon);
    const start = this.nearestPiece(latlon, 200);

    if (!start) return this._straightLineSuggestion(p, isTarget);
    if (isTarget(start)) {
      return { path: [latlon, toLatLon(start.mid)], distance: dist(p, start.mid), piece: start };
    }

    const distTo = new Map();
    const prev = new Map(); // nó -> [nó anterior, trecho]
    const heap = new MinHeap();
    for (const node of [start.na, start.nb]) {
      const d = dist(p, this.nodeXY.get(node));
      if (!distTo.has(node) || d < distTo.get(node)) {
        distTo.set(node, d);
        heap.push(d, node);
      }
    }

    while (heap.size) {
      const [d, node] = heap.pop();
      if (d > distTo.get(node)) continue;
      for (const idx of this.adj.get(node)) {
        const piece = this.pieces[idx];
        if (isTarget(piece)) {
          return this._buildPath(latlon, node, prev, piece, d);
        }
        const other = piece.na === node ? piece.nb : piece.na;
        const nd = d + piece.len;
        if (!distTo.has(other) || nd < distTo.get(other)) {
          distTo.set(other, nd);
          prev.set(other, [node, idx]);
          heap.push(nd, other);
        }
      }
    }
    // Componente desconectado (ex.: ruas pendentes do outro lado de um rio sem ponte mapeada).
    return this._straightLineSuggestion(p, isTarget);
  }

  _buildPath(latlon, endNode, prev, target, distance) {
    const nodes = [endNode];
    let n = endNode;
    while (prev.has(n)) {
      n = prev.get(n)[0];
      nodes.push(n);
    }
    nodes.reverse();
    const path = [latlon, ...nodes.map((k) => this.proj.toLatLon(this.nodeXY.get(k)))];
    path.push(this.proj.toLatLon(target.mid));
    return { path, distance: distance + target.len / 2, piece: target };
  }

  _straightLineSuggestion(p, isTarget) {
    let best = null;
    let bestD = Infinity;
    for (const piece of this.pieces) {
      if (!isTarget(piece)) continue;
      const d = dist(p, piece.mid);
      if (d < bestD) {
        bestD = d;
        best = piece;
      }
    }
    if (!best) return null;
    return { path: [this.proj.toLatLon(p), this.proj.toLatLon(best.mid)], distance: bestD, piece: best };
  }

  static streetLabel(piece) {
    if (piece.name) return piece.name;
    return `Sem nome (${HIGHWAY_LABELS[piece.highway] || 'via'})`;
  }

  /**
   * Resumo por rua (agrupado pelo nome): total, já procurado, pendente e
   * distância do ponto de referência até o trecho pendente mais próximo.
   */
  streetSummary(refLatLon) {
    const ref = this.proj.toXY(refLatLon || this.center);
    const streets = new Map();
    for (const piece of this.pieces) {
      const label = StreetNetwork.streetLabel(piece);
      const key = piece.name ? `n:${piece.name}` : `w:${piece.wayId}`;
      let s = streets.get(key);
      if (!s) {
        s = { key, label, total: 0, covered: 0, nearest: Infinity, pending: [] };
        streets.set(key, s);
      }
      s.total += piece.len;
      if (this.covered.has(piece.idx)) {
        s.covered += piece.len;
      } else {
        s.pending.push(piece.idx);
        s.nearest = Math.min(s.nearest, dist(ref, piece.mid));
      }
    }
    return [...streets.values()].map((s) => ({ ...s, remaining: s.total - s.covered }));
  }
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(priority, value) {
    const a = this.items;
    a.push([priority, value]);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent][0] <= a[i][0]) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}
