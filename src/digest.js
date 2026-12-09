// lib/digest.js — сводка за день.

import { api } from './sdk.js';
import { TYPES } from './config.js';
import { kv } from './sdk.js';
import { findsSince } from './store.js';
import { esc, startOfLocalDay } from './util.js';
import { icon } from './view.js';

/** Короткий блок «находки за день» для вечернего сообщения. */
export async function digestBlock() {
  const now = Math.floor(Date.now() / 1000);
  const items = await findsSince(startOfLocalDay(now));
  if (!items.length) return [];
  const lines = ['', `📬 <b>Находки за день: ${items.length}</b>`];
  for (const f of items.slice(0, 12)) lines.push(`${icon(f.type)} ${esc(f.title ?? 'без названия')}${f.draft ? ' ✍️' : ''}`);
  if (items.length > 12) lines.push(`…и ещё ${items.length - 12}. Все: /digest`);
  const broken = items.filter((f) => f.status !== 'done').length;
  if (broken) lines.push(`⚠️ Не разобрано: ${broken} — /retry`);
  return lines;
}

export async function sendDigest(chatId, { quietIfEmpty = false } = {}) {
  chatId = chatId ?? (await kv.get('owner_id'));
  if (!chatId) return;
  const now = Math.floor(Date.now() / 1000);
  const items = await findsSince(startOfLocalDay(now));
  if (!items.length) {
    if (!quietIfEmpty) await api.sendMessage({ chat_id: chatId, text: '📭 INBOX за сегодня: пусто.' });
    return;
  }
  const lines = [`📬 <b>INBOX за сегодня: ${items.length}</b>`];
  for (const type of TYPES) {
    const group = items.filter((f) => f.type === type);
    if (!group.length) continue;
    lines.push('', `${icon(type)} <b>${esc(type)}</b>`);
    for (const f of group) lines.push(`• ${esc(f.title)}: ${esc(f.nextStep)}${f.draft ? ' ✍️' : ''}`);
  }
  const broken = items.filter((f) => f.status !== 'done');
  if (broken.length) lines.push('', `⚠️ Не разобрано: ${broken.length}. Команда /retry разберёт их заново.`);
  const drafts = items.filter((f) => f.draft && !f.sentToDrafts).length;
  if (drafts) lines.push('', `✍️ Черновиков, ещё не отправленных в канал: ${drafts}.`);
  await api.sendMessage({ chat_id: chatId, text: lines.join('\n'), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
}
