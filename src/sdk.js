// src/sdk.js — тонкая прослойка над Cloudflare Workers: Telegram API, хранилище настроек, фоновые задачи.

let env = null;
let ctx = null;
const tasksMap = {};

export function init(e, c) { env = e; ctx = c; }
export function registerTasks(map) { Object.assign(tasksMap, map); }
export const getDb = () => env.DB;
export const getAI = () => env.AI ?? null;

export const fetch = (...a) => globalThis.fetch(...a);

export class InputFile {
  constructor(bytes, name, opts = {}) { this.bytes = bytes; this.name = name; this.type = opts.type ?? 'application/octet-stream'; }
}

class BotApiError extends Error {
  constructor(method, body) {
    super(body?.description ?? 'Bot API error');
    this.method = method; this.code = body?.error_code; this.description = body?.description; this.parameters = body?.parameters;
  }
}

function hasFile(v) {
  if (v instanceof InputFile) return true;
  if (Array.isArray(v)) return v.some(hasFile);
  if (v && typeof v === 'object') return Object.values(v).some(hasFile);
  return false;
}

async function call(method, params = {}) {
  const url = `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`;
  let init;
  if (hasFile(params)) {
    const form = new FormData();
    let n = 0;
    const swap = (v) => {
      if (v instanceof InputFile) {
        const key = `f${n++}`;
        form.append(key, new Blob([v.bytes], { type: v.type }), v.name);
        return `attach://${key}`;
      }
      if (Array.isArray(v)) return v.map(swap);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
      return v;
    };
    for (const [k, v] of Object.entries(params)) {
      const s = swap(v);
      form.append(k, typeof s === 'string' ? s : JSON.stringify(s));
    }
    init = { method: 'POST', body: form };
  } else {
    init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) };
  }
  const res = await globalThis.fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!body?.ok) throw new BotApiError(method, body);
  return body.result;
}

export const api = new Proxy({}, {
  get: (_, method) => {
    if (method === 'getFileContent') {
      return async (fileId) => {
        const f = await call('getFile', { file_id: fileId });
        const res = await globalThis.fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.file_path}`);
        return new Uint8Array(await res.arrayBuffer());
      };
    }
    return (params) => call(method, params);
  },
});

const now = () => Math.floor(Date.now() / 1000);

export const kv = {
  async get(key) {
    const r = await env.DB.prepare('SELECT value, expires FROM settings WHERE key = ?').bind(key).first();
    if (!r || (r.expires && r.expires < now())) return null;
    return JSON.parse(r.value);
  },
  async set(key, value, opts = {}) {
    const exp = opts.ttl ? now() + opts.ttl : null;
    await env.DB.prepare('INSERT INTO settings (key, value, expires) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, expires = ?3')
      .bind(key, JSON.stringify(value), exp).run();
    return true;
  },
  async delete(key) {
    await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
    return true;
  },
};

export const cache = {
  /** true, если ключа не было (и он записан). */
  async add(key, value, opts = {}) {
    await env.DB.prepare('DELETE FROM settings WHERE key = ? AND expires IS NOT NULL AND expires < ?').bind(key, now()).run();
    const r = await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value, expires) VALUES (?, ?, ?)')
      .bind(key, JSON.stringify(value), opts.ttl ? now() + opts.ttl : null).run();
    return (r.meta?.changes ?? 0) > 0;
  },
};

export const tasks = {
  async enqueue(name, input = {}) {
    const fn = tasksMap[name];
    if (!fn) throw new Error(`Нет задачи ${name}`);
    ctx.waitUntil(fn(input).catch((e) => console.error(`task ${name}:`, e?.message)));
  },
};
