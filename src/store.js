// src/store.js — работа с базой D1.

import { getDb } from './sdk.js';

const COLS = {
  kind: 'kind', text: 'text', link: 'link', fileId: 'file_id', source: 'source', chatId: 'chat_id',
  messageId: 'message_id', replyId: 'reply_id', status: 'status', type: 'type', title: 'title', slug: 'slug',
  tags: 'tags', summary: 'summary', nextStep: 'next_step', useForMe: 'use_for_me', draft: 'draft',
  imageIdea: 'image_idea', error: 'error', sentToDrafts: 'sent_to_drafts', createdAt: 'created_at', todoId: 'todo_id',
};
const REV = Object.fromEntries(Object.entries(COLS).map(([k, v]) => [v, k]));

function toFind(r) {
  if (!r) return null;
  const f = { id: r.id };
  for (const [col, key] of Object.entries(REV)) f[key] = r[col];
  return f;
}
const toFinds = (res) => (res.results ?? []).map(toFind);

export async function saveFind(values) {
  const keys = Object.keys(values).filter((k) => COLS[k]);
  const sql = `INSERT INTO finds (${keys.map((k) => COLS[k]).join(',')}) VALUES (${keys.map(() => '?').join(',')}) RETURNING *`;
  return toFind(await getDb().prepare(sql).bind(...keys.map((k) => values[k] ?? null)).first());
}

export async function getFind(id) {
  return toFind(await getDb().prepare('SELECT * FROM finds WHERE id = ?').bind(id).first());
}

export async function updateFind(id, values) {
  const keys = Object.keys(values).filter((k) => COLS[k]);
  if (!keys.length) return;
  await getDb().prepare(`UPDATE finds SET ${keys.map((k) => `${COLS[k]} = ?`).join(', ')} WHERE id = ?`)
    .bind(...keys.map((k) => values[k] ?? null), id).run();
}

export async function deleteFind(id) {
  const r = await getDb().prepare('DELETE FROM finds WHERE id = ?').bind(id).run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function findsSince(unix) {
  return toFinds(await getDb().prepare('SELECT * FROM finds WHERE created_at >= ? ORDER BY id').bind(unix).all());
}
export async function findsAfterId(id) {
  return toFinds(await getDb().prepare('SELECT * FROM finds WHERE id > ? ORDER BY id').bind(id).all());
}
export async function lastFinds(limit) {
  return toFinds(await getDb().prepare('SELECT * FROM finds ORDER BY id DESC LIMIT ?').bind(limit).all());
}
export async function failedFinds(limit) {
  return toFinds(await getDb().prepare("SELECT * FROM finds WHERE status = 'error' OR (status = 'new' AND created_at < strftime('%s','now') - 120) ORDER BY id DESC LIMIT ?").bind(limit).all());
}
