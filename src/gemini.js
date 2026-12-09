// lib/gemini.js — разбор находки через Gemini API (бесплатный уровень Google AI Studio).

import { fetch, kv } from './sdk.js';
import { GEMINI_MODEL } from './config.js';
import { SYSTEM, SCHEMA_HINT, normalize } from './prompt.js';

export const GEMINI_KEY_NAME = 'gemini_api_key';
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** Находит рабочую Flash-модель, если заданная в config не подошла. */
async function pickModel(apiKey) {
  const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const ok = (data?.models ?? []).filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'));
  const score = (n) => (n.includes('flash') ? 2 : 0) + (n.includes('lite') ? 1 : 0) - (/preview|exp|tts|image|audio|live|embed/.test(n) ? 10 : 0);
  ok.sort((a, b) => score(b.name) - score(a.name) || b.name.localeCompare(a.name));
  return ok[0]?.name?.replace(/^models\//, '') ?? null;
}

async function callModel(apiKey, model, body, timeoutMs) {
  return fetch(`${BASE}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs), // Cloudflare даёт фоновой задаче ~30 с
  });
}

async function saveUsage(model, u) {
  console.log('gemini tokens', model, JSON.stringify({ in: u.promptTokenCount, out: u.candidatesTokenCount, think: u.thoughtsTokenCount, total: u.totalTokenCount }));
  try {
    const day = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    const k = `usage:${day}`;
    const cur = (await kv.get(k)) ?? { calls: 0, in: 0, out: 0, total: 0 };
    cur.calls += 1; cur.in += u.promptTokenCount ?? 0; cur.out += (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0); cur.total += u.totalTokenCount ?? 0;
    cur.model = model;
    await kv.set(k, cur, { ttl: 40 * 86400 });
  } catch (e) { console.error('usage save failed', e?.message); }
}

/** Любой запрос к Gemini с ответом-JSON. → { ok, json } или { ok: false, error, status } */
export async function geminiJSON(system, text, { image = null, timeoutMs = 24000 } = {}) {
  const apiKey = await kv.get(GEMINI_KEY_NAME);
  if (!apiKey) return { ok: false, error: 'Нет ключа Gemini. Пришли мне: /gkey AIza…' };

  const parts = [];
  if (image) parts.push({ inline_data: { mime_type: image.mime, data: image.data } });
  parts.push({ text });
  const body = {
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8192 },
  };

  let model = (await kv.get('gemini_model')) ?? GEMINI_MODEL;
  let res;
  try {
    res = await callModel(apiKey, model, body, timeoutMs);
    if (res.status === 404 || res.status === 400) {
      const picked = await pickModel(apiKey);
      if (picked && picked !== model) {
        model = picked;
        res = await callModel(apiKey, model, body, timeoutMs);
        if (res.ok) await kv.set('gemini_model', model);
      }
    }
  } catch (e) {
    return { ok: false, error: e?.name === 'TimeoutError' ? 'Gemini долго думал (перегружен). Нажми «Ещё раз».' : `Нет связи с Gemini: ${e.message}` };
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message ?? res.statusText;
    const status = res.status;
    if (status === 400 && /API key/i.test(msg)) return { ok: false, status, error: 'Ключ Gemini не подходит. Пришли новый: /gkey AIza…' };
    if (status === 403) return { ok: false, status, error: 'Ключ Gemini не подходит или API не включён. Пришли новый: /gkey AIza…' };
    if (status === 429) return { ok: false, status, error: 'Бесплатный лимит Gemini на сейчас исчерпан. Нажми «Ещё раз» позже или /retry.' };
    return { ok: false, status, error: `Gemini ${status}: ${msg}` };
  }

  await saveUsage(model, data?.usageMetadata ?? {});

  const cand = data?.candidates?.[0];
  if (!cand) return { ok: false, error: 'Gemini не ответил (возможно, сработал фильтр).' };
  const out = (cand.content?.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');
  try {
    return { ok: true, json: JSON.parse(out.replace(/^```(?:json)?\s*|\s*```$/g, '')) };
  } catch {
    return { ok: false, error: 'Не смог прочитать ответ Gemini. Нажми «Ещё раз».' };
  }
}

export async function analyzeWithGemini(prompt, image) {
  const r = await geminiJSON(SYSTEM, `${prompt}\n\n${SCHEMA_HINT}`, { image });
  return r.ok ? { ok: true, result: normalize(r.json) } : r;
}
