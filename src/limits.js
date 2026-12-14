/** A counting semaphore: at most `size` holders at once, the rest wait in order. */
export class Semaphore {
  constructor(size) { this.size = size; this.held = 0; this.queue = []; }
  async acquire() {
    if (this.held < this.size) { this.held++; return; }
    await new Promise((r) => this.queue.push(r));
  }
  release() {
    const next = this.queue.shift();
    if (next) next(); else this.held--;
  }
  async run(fn) {
    await this.acquire();
    try { return await fn(); } finally { this.release(); }
  }
}

/** One semaphore per key (an MX host), created on first use and dropped when idle. */
export class KeyedSemaphore {
  constructor(size) { this.size = size; this.map = new Map(); }
  async run(key, fn) {
    let s = this.map.get(key);
    if (!s) { s = new Semaphore(this.size); this.map.set(key, s); }
    try { return await s.run(fn); } finally {
      if (s.held === 0 && s.queue.length === 0) this.map.delete(key);
    }
  }
}

/** Fixed-window counter: `allow(key)` is false once `limit` hits land inside `windowMs`. A call may bring its own limit. */
export class RateLimiter {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.map = new Map(); }
  allow(key, now = Date.now(), limit = this.limit) {
    let e = this.map.get(key);
    if (!e || now - e.start >= this.windowMs) { e = { start: now, count: 0 }; this.map.set(key, e); }
    if (this.map.size > 50000) this.sweep(now);
    if (e.count >= limit) return { ok: false, retryAfter: Math.ceil((e.start + this.windowMs - now) / 1000) };
    e.count++;
    return { ok: true };
  }
  sweep(now) {
    for (const [k, e] of this.map) if (now - e.start >= this.windowMs) this.map.delete(k);
  }
}

/**
 * The unit a per-address limit counts against: the IPv4 address itself, or the /64 network of an
 * IPv6 address (one home or phone usually holds a whole /64, so counting single addresses is no limit).
 */
export function ipBucket(ip) {
  let a = String(ip || '').trim().toLowerCase().split('%')[0];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) a = mapped[1];
  if (!a.includes(':')) return a;
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? [] : (tail ? tail.split(':') : []);
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}
