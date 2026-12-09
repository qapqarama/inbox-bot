// lib/view.js — как находка выглядит в чате и в .md.

import { esc, localDate } from './util.js';

const TYPE_ICON = { 'тест': '🧪', 'учёба': '📚', 'контент': '✍️', 'обсудить': '💬', 'обдумать': '🤔' };
export const icon = (type) => TYPE_ICON[type] ?? '📥';

/** Короткий разбор для чата (HTML). */
export function findCard(f) {
  if (f.status === 'new') return '📥 Принял, разбираю…';
  if (f.status === 'error') return `⚠️ Сохранил, но разобрать не вышло.\n${esc(f.error)}`;
  const lines = [
    `${icon(f.type)} <b>${esc(f.title)}</b> · ${esc(f.type)}`,
    esc(f.tags),
    '',
    esc(f.summary),
    '',
    `<b>Шаг:</b> ${esc(f.nextStep)}`,
    `<b>Тебе:</b> ${esc(f.useForMe)}`,
  ];
  if (f.draft) lines.push('', '✍️ Есть черновик поста: «Черновик» покажет его, «В черновики» отправит в канал черновиков.');
  return lines.join('\n');
}

export function findKeyboard(f) {
  if (f.status === 'new') return undefined;
  const row1 = [];
  if (f.status === 'done') row1.push({ text: f.todoId ? '✓ В делах' : '→ В дела', callback_data: `f:${f.id}` });
  if (f.status === 'error') row1.push({ text: '🔁 Ещё раз', callback_data: `r:${f.id}` });
  if (f.draft) {
    row1.push({ text: '👀 Черновик', callback_data: `v:${f.id}` });
    row1.push({ text: f.sentToDrafts ? '✓ В черновиках' : '📤 В черновики', callback_data: `d:${f.id}` });
  }
  const row2 = [
    { text: '🔁 Переразобрать', callback_data: `r:${f.id}` },
    { text: '🗑 Удалить', callback_data: `x:${f.id}` },
  ];
  return { inline_keyboard: [row1, f.status === 'error' ? [row2[1]] : row2].filter((r) => r.length) };
}

/** Пост для канала черновиков (HTML). */
export function draftPost(f) {
  const parts = [esc(f.draft)];
  if (f.imageIdea) parts.push('', `🖼 <i>Картинка:</i> <code>${esc(f.imageIdea)}</code>`);
  parts.push('', `<i>Из INBOX #${f.id} · ${esc(f.type)}${f.link ? ` · ${esc(f.link)}` : ''}</i>`);
  return parts.join('\n');
}

/** Имя файла заметки как на Mac: YYYY-MM-DD-slug.md */
export function noteName(f) {
  const { day } = localDate(f.createdAt);
  const slug = String(f.slug || `find-${f.id}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || `find-${f.id}`;
  return `${day}-${slug}.md`;
}

/** Заметка в формате 00_INBOX. */
export function noteMarkdown(f) {
  const { day, time } = localDate(f.createdAt);
  const out = [
    `# ${f.title || `Находка #${f.id}`}`,
    '',
    `- **Дата:** ${day}, ${time}`,
    `- **Источник:** ${f.source || 'INBOX-бот'}`,
    `- **Исходный текст:** ${(f.text || '(без текста)').replace(/\n/g, ' ')}`,
    `- **Ссылка:** ${f.link || 'нет'}`,
    `- **Тип:** ${f.type || 'не разобрано'}`,
    `- **Теги:** ${f.tags || ''}`,
    `- **Следующий шаг:** ${f.nextStep || ''}`,
  ];
  if (f.summary) out.push('', '## Что это', f.summary);
  if (f.useForMe) out.push('', '## Как использовать мне', f.useForMe);
  if (f.draft) out.push('', '## Черновик поста', '', f.draft);
  if (f.imageIdea) out.push('', `Картинка: \`${f.imageIdea}\``);
  return out.join('\n') + '\n';
}
