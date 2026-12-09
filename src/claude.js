// lib/claude.js — разбор находки через Claude API (обычный HTTP-запрос).
// В рантайме Serverless нет npm-пакетов, поэтому без SDK, через fetch из 'sdk'.

import { fetch, kv } from './sdk.js';
import { MODEL, EFFORT } from './config.js';
import { SCHEMA, SYSTEM, normalize } from './prompt.js';

export const KEY_NAME = 'anthropic_api_key';

/**
 * prompt — текст запроса (lib/prompt.js);
 * image — { data: base64, mime } (или null).
 * Возвращает { ok: true, result } или { ok: false, error }.
 */
export async function analyzeWithClaude(prompt, image) {
  const apiKey = await kv.get(KEY_NAME);
  if (!apiKey) return { ok: false, error: 'Нет ключа Claude API. Пришли мне: /key sk-ant-…' };

  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } });
  content.push({ type: 'text', text: prompt });

  const isHaiku = MODEL.includes('haiku');
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2026-10-21',
        // Запасная модель, если основная откажется (у Haiku такого нет).
        ...(isHaiku ? {} : { 'anthropic-beta': 'server-side-fallback-2026-07-01' }),
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 8000,
        ...(isHaiku ? {} : { fallbacks: 'default' }),
        output_config: { effort: EFFORT, format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content }],
      }),
    });
  } catch (e) {
    return { ok: false, error: `Нет связи с Claude API: ${e.message}` };
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message ?? res.statusText;
    if (res.status === 401) return { ok: false, error: 'Ключ Claude API не подходит. Пришли новый: /key sk-ant-…' };
    if (res.status === 429 || res.status === 529) return { ok: false, error: 'Claude перегружен или кончился лимит. Нажми «Ещё раз» позже.' };
    return { ok: false, error: `Claude API ${res.status}: ${msg}` };
  }
  if (data?.stop_reason === 'refusal') return { ok: false, error: 'Claude отказался разбирать эту находку.' };
  if (data?.stop_reason === 'max_tokens') return { ok: false, error: 'Ответ обрезался. Нажми «Ещё раз».' };

  const textBlock = (data?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return { ok: true, result: normalize(JSON.parse(textBlock)) };
  } catch {
    return { ok: false, error: 'Не смог прочитать ответ Claude. Нажми «Ещё раз».' };
  }
}
