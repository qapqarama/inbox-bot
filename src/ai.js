// lib/ai.js — какой моделью разбирать (переключается в config.js: PROVIDER).
// Gemini — основной (читает скрины, длинные страницы). Workers AI — бесплатный запасной для текста.

import { PROVIDER, FALLBACK_WORKERS_AI } from './config.js';
import { buildPrompt, SYSTEM, SCHEMA_HINT, normalize } from './prompt.js';
import { analyzeWithGemini } from './gemini.js';
import { analyzeWithClaude } from './claude.js';
import { workersJSON } from './workersai.js';

export async function analyzeFind(find, page, image, opts = {}) {
  const prompt = buildPrompt(find, page, { ...opts, hasImage: !!image });
  if (PROVIDER === 'claude') return analyzeWithClaude(prompt, image);
  const r = await analyzeWithGemini(prompt, image);
  if (r.ok || !FALLBACK_WORKERS_AI) return r;
  // Gemini не смог: пробуем запасной (без картинки).
  // Без подписи скрин запасной модели не объяснить: оставляем на /retry.
  if (image && !(find.text ?? '').trim() && !find.link) return r;
  // Запасной модели — короче: бесплатных «нейронов» Workers AI мало.
  const textPrompt = buildPrompt(find, page ? page.slice(0, 3500) : page, opts);
  const w = await workersJSON(SYSTEM, `${textPrompt}\n\n${SCHEMA_HINT}`);
  if (!w.ok) return { ok: false, error: `${r.error} Запасная модель тоже не ответила: ${w.error}` };
  return { ok: true, result: normalize(w.json), via: 'workers-ai' };
}
