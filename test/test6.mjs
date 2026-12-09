// Автоочистка INBOX: черновик ушёл в группу → исходное сообщение находки удаляется из лички.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { makeD1 } from './d1mock.mjs';
const P = process.argv[2] ?? process.cwd();
const DB = makeD1(fs.readFileSync(P + '/schema.sql', 'utf8'));
const calls = [];
let geminiReply = null;
let mid = 5000;
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    calls.push({ method, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: method === 'sendMessage' ? { message_id: ++mid } : true }));
  }
  if (url.includes('generativelanguage')) {
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(geminiReply) }] } }], usageMetadata: {} }));
  }
  throw new Error('unexpected fetch ' + url);
};
const env = { DB, BOT_TOKEN: 'x', WEBHOOK_SECRET: 's', AI: { run: async () => ({ response: '{}' }) } };
const waits = [];
const ctx = { waitUntil: (p) => waits.push(p) };
const flush = async () => { while (waits.length) await waits.shift(); };
const worker = (await import(P + '/src/index.js')).default;
const post = async (u) => { await worker.fetch(new Request('https://x/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify(u) }), env, ctx); await flush(); };
const OWNER = 42, GROUP = -100888, THREAD = 7;
const now = Math.floor(Date.now() / 1000);
const base = { title: 'T', slug: 't', tags: ['a'], summary: 's', next_step: 'n', use_for_me: 'u', image_idea: 'img' };

await post({ message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/start', date: now } });
await DB.prepare("INSERT INTO settings (key,value) VALUES ('gemini_api_key', '\"AIzaTEST\"')").run();
await post({ message: { message_id: 2, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: '/bind', is_topic_message: true, message_thread_id: THREAD, date: now } });

// 1) находка с постом → в группу, исходник удалён, разбор бота остаётся
geminiReply = { ...base, type: 'контент', post_draft: 'Пост про штуку' };
calls.length = 0;
await post({ message: { message_id: 10, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: 'классная штука, в пост', date: now } });
assert.ok(calls.find((c) => c.method === 'sendMessage' && c.body.chat_id === GROUP && c.body.text.includes('Пост про штуку')), 'draft in group');
assert.ok(calls.find((c) => c.method === 'deleteMessage' && c.body.chat_id === OWNER && c.body.message_id === 10), 'source deleted');
assert.ok(!calls.find((c) => c.method === 'deleteMessage' && c.body.chat_id === GROUP), 'nothing deleted in drafts group');

// 2) находка без поста → не трогаем
geminiReply = { ...base, type: 'тест', post_draft: '' };
calls.length = 0;
await post({ message: { message_id: 11, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: 'потестить потом', date: now } });
assert.ok(!calls.find((c) => c.method === 'deleteMessage' && c.body.message_id === 11), 'no-draft find kept');

// 3) /cleaninbox: только находки, чьи черновики уже в группе
calls.length = 0;
await post({ message: { message_id: 12, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/cleaninbox', date: now } });
const del = calls.filter((c) => c.method === 'deleteMessage').map((c) => c.body.message_id);
assert.ok(del.includes(10) && !del.includes(11), 'cleaninbox deletes only sent: ' + del);
console.log('test6 ok');
