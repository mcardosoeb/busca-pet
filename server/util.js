// Utilidades HTTP compartilhadas pelo servidor.

export function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function readBody(req, limit) {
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

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export const httpError = (status, message) => Object.assign(new Error(message), { status });

/** IP do cliente (o Railway informa o original em X-Forwarded-For). */
export function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (typeof fwd === 'string' && fwd.split(',')[0].trim()) || req.socket.remoteAddress || '?';
}

/** Limite simples de requisições por IP numa janela de tempo. */
export function rateLimiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [ip, list] of hits) {
      const kept = list.filter((t) => t > cutoff);
      if (kept.length) hits.set(ip, kept);
      else hits.delete(ip);
    }
  }, windowMs).unref();
  return (ip) => {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter((t) => t > now - windowMs);
    if (list.length >= max) throw httpError(429, 'Muitas tentativas. Espere um pouco e tente de novo.');
    list.push(now);
    hits.set(ip, list);
  };
}
