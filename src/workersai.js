// src/workersai.js — Cloudflare Workers AI: бесплатный запасной «мозг» (только текст).

import { getAI } from './sdk.js';
import { WORKERS_AI_MODEL } from './config.js';

export function parseJSONLoose(text) {
  const t = String(text ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}

export async function workersJSON(system, text, { maxTokens = 2048 } = {}) {
  const ai = getAI();
  if (!ai) return { ok: false, error: 'Workers AI не подключён.' };
  try {
    const r = await ai.run(WORKERS_AI_MODEL, {
      messages: [{ role: 'system', content: `${system}\nОтвечай только JSON-объектом, без пояснений.` }, { role: 'user', content: text }],
      max_tokens: maxTokens,
    });
    const out = r?.response;
    const json = out && typeof out === 'object' ? out : parseJSONLoose(out);
    if (!json) return { ok: false, error: 'Workers AI вернул не JSON.' };
    return { ok: true, json };
  } catch (e) {
    return { ok: false, error: `Workers AI: ${e?.message ?? e}` };
  }
}
