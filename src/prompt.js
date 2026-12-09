// lib/prompt.js — инструкция для разбора (общая для Gemini и Claude).

import { ABOUT_ME, TYPES } from './config.js';
import { STYLE } from './style.js';

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'slug', 'type', 'tags', 'summary', 'next_step', 'use_for_me', 'post_draft', 'image_idea'],
  properties: {
    title:      { type: 'string', description: 'Короткое название находки, 3–7 слов, по-русски' },
    slug:       { type: 'string', description: 'То же латиницей в kebab-case, до 5 слов, для имени файла' },
    type:       { type: 'string', enum: TYPES },
    tags:       { type: 'array', items: { type: 'string' }, description: '3–6 тегов без #, по-русски или латиницей' },
    summary:    { type: 'string', description: 'Что это, 1–2 предложения' },
    next_step:  { type: 'string', description: 'Один конкретный следующий шаг, одна строка' },
    use_for_me: { type: 'string', description: 'Как это использовать именно мне (с учётом обо мне), 2–3 предложения' },
    post_draft: { type: 'string', description: 'Черновик поста для моего канала. Пусто, если для поста не годится' },
    image_idea: { type: 'string', description: 'Промпт для картинки к посту (по-английски, одна строка). Пусто, если поста нет' },
  },
};


export const SYSTEM = `Ты разбираешь мой личный INBOX: я пересылаю в Telegram-бота находки
(инструменты, нейросети, курсы, новости, мысли). Для каждой находки ты возвращаешь
короткий разбор строго по схеме.

Обо мне:
${ABOUT_ME}

Типы:
- тест: инструмент/модель/сервис, который стоит попробовать руками;
- учёба: курс, гайд, туториал, лекция;
- контент: тема, из которой выйдет пост для моего канала;
- обсудить: стоит показать или обсудить с кем-то;
- обдумать: мысль или идея, которой нужно время.

Правила:
- Не выдумывай факты. Если из текста и страницы что-то неясно, так и скажи.
- Следующий шаг: одно действие, которое можно сделать за 5–30 минут.
- «Как использовать мне» — конкретно под мою работу и канал, без общих слов.
- Черновик поста пиши для любой находки, из которой реально выйдет пост
  (не только для типа «контент»): от первого лица, 400–900 знаков, моим голосом (ниже).
  Если поста не выйдет, оставь пустым.
- Всё по-русски, кроме slug и image_idea.

Мой голос для черновиков постов:
${STYLE}`;

export const SCHEMA_HINT = `Ответь только JSON-объектом с полями:
{"title": string, "slug": string, "type": одно из ${JSON.stringify(TYPES)}, "tags": [string],
 "summary": string, "next_step": string, "use_for_me": string, "post_draft": string, "image_idea": string}`;

/** Текст запроса по находке. */
export function buildPrompt(find, page, opts = {}) {
  const parts = [`Находка (тип сообщения: ${find.kind}).`];
  if (find.source) parts.push(`Переслано из: ${find.source}`);
  if (opts.hasImage) parts.push('Скрин/фото приложен: прочитай, что на нём. Текст ниже — моя подпись, зачем я это закинул; она главнее.');
  else if (find.kind === 'photo' || find.kind === 'video' || find.kind === 'document') parts.push('Это скрин/медиа: само изображение не показано. Текст ниже — моя подпись, зачем я это закинул; опирайся на неё.');
  parts.push(`Текст:\n${find.text || '(без текста)'}`);
  if (find.link) parts.push(`Ссылка: ${find.link}`);
  if (page) parts.push(`Текст страницы по ссылке (обрезан):\n${page}`);
  else if (find.link) parts.push('Страницу по ссылке открыть не удалось.');
  if (opts.forceDraft) parts.push('Даже если находка не очень подходит для поста, напиши для неё лучший возможный черновик поста для моего канала (post_draft не пустой) и идею картинки.');
  return parts.join('\n\n');
}

/** Приводит ответ модели к нужному виду. */
export function normalize(x) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    title: str(x.title) || 'Находка',
    slug: str(x.slug),
    type: TYPES.includes(x.type) ? x.type : 'обдумать',
    tags: Array.isArray(x.tags) ? x.tags.map(String).slice(0, 8) : [],
    summary: str(x.summary),
    next_step: str(x.next_step),
    use_for_me: str(x.use_for_me),
    post_draft: str(x.post_draft),
    image_idea: str(x.image_idea),
  };
}
