// Cliente da busca compartilhada: envia minhas mudanças em lotes e recebe as dos outros em tempo real.

import { API_BASE } from './config.js';

const FLUSH_MS = 3000;

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API_BASE}/api/searches${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* sem corpo */
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || `Erro ${res.status} no servidor`), { status: res.status });
  return data;
}

export function shareLink(code) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('busca', code);
  return url.toString();
}

export function codeFromUrl() {
  const code = new URLSearchParams(location.search).get('busca');
  return code && /^[a-z0-9]{4,16}$/.test(code) ? code : null;
}

export function clearCodeFromUrl() {
  const url = new URL(location.href);
  url.searchParams.delete('busca');
  history.replaceState(null, '', url);
}

export const createShared = (search, name) => api('', { method: 'POST', body: { search, name } });
export const joinShared = (code, name) => api(`/${code}/join`, { method: 'POST', body: { name } });
export const fetchSnapshot = (code) => api(`/${code}`);

export class SharedSession {
  /**
   * @param {{code: string, pid: string}} info
   * @param {{onEvent: Function, onStatus: Function, onReconnect: Function}} handlers
   */
  constructor(info, handlers) {
    this.code = info.code;
    this.pid = info.pid;
    this.handlers = handlers;
    this.changes = new Map(); // id do trecho -> procurado?
    this.track = [];
    this.pos = null;
    this.tracking = undefined;
    this.timer = null;
    this.sending = false;
    this.source = null;
    this.everOpened = false;
    this.closed = false;
  }

  connect() {
    if (this.closed) return;
    this.source = new EventSource(`${API_BASE}/api/searches/${this.code}/events?pid=${encodeURIComponent(this.pid)}`);
    this.source.onopen = () => {
      this.handlers.onStatus('online');
      if (this.everOpened) this.handlers.onReconnect();
      this.everOpened = true;
      this.flush();
    };
    this.source.onerror = () => this.handlers.onStatus('offline');
    this.source.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (ev.by && ev.by.id === this.pid && ev.type === 'update') return; // eco das minhas mudanças
        this.handlers.onEvent(ev);
      } catch (err) {
        console.warn('Evento inválido', err);
      }
    };
    // Celular em segundo plano pode derrubar a conexão sem avisar: reconecta ao voltar.
    document.addEventListener('visibilitychange', this._onVisible = () => {
      if (document.visibilityState === 'visible' && this.source?.readyState === EventSource.CLOSED) {
        this.source.close();
        this.connect();
      }
    });
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.source?.close();
    document.removeEventListener('visibilitychange', this._onVisible);
  }

  setCovered(ids, value) {
    for (const id of ids) this.changes.set(id, value);
    this._schedule();
  }

  addTrackPoint(latlon) {
    this.track.push([latlon[0], latlon[1]]);
    this._schedule();
  }

  setPosition(latlon, acc) {
    this.pos = { lat: latlon[0], lon: latlon[1], acc };
    this._schedule();
  }

  setTracking(on) {
    this.tracking = on;
    this.flush();
  }

  _schedule() {
    if (!this.timer) this.timer = setTimeout(() => this.flush(), FLUSH_MS);
  }

  async flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.closed) return;
    if (this.sending) return this._schedule();
    if (!this.changes.size && !this.track.length && !this.pos && this.tracking === undefined) return;
    const body = {
      pid: this.pid,
      changes: [...this.changes].map(([id, v]) => [id, v ? 1 : 0]),
      track: this.track,
      pos: this.pos,
      tracking: this.tracking,
    };
    this.changes = new Map();
    this.track = [];
    this.pos = null;
    this.tracking = undefined;
    this.sending = true;
    try {
      await api(`/${this.code}/update`, { method: 'POST', body });
    } catch (err) {
      // Sem internet: devolve à fila (mudanças mais novas têm prioridade).
      for (const [id, v] of body.changes) if (!this.changes.has(id)) this.changes.set(id, !!v);
      this.track = body.track.concat(this.track);
      this.pos = this.pos || body.pos;
      if (this.tracking === undefined) this.tracking = body.tracking;
      if (err.status === 404 || err.status === 403) this.handlers.onStatus('gone');
      else this._schedule();
    } finally {
      this.sending = false;
    }
  }

  get hasPending() {
    return this.changes.size > 0;
  }

  async updateArea(radius, ways) {
    await this.flush();
    return api(`/${this.code}/area`, { method: 'PUT', body: { pid: this.pid, radius, ways } });
  }
}
