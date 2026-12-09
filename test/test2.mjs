import fs from 'node:fs'; import assert from 'node:assert/strict'; import { makeD1 } from './d1mock.mjs';
const P = process.argv[2] ?? process.cwd(); const DB = makeD1(fs.readFileSync(P + '/schema.sql', 'utf8'));
let st = 200; const calls = [];
globalThis.fetch = async (url, init) => { url = String(url);
  if (url.includes('api.telegram.org')) { calls.push({ m: url.split('/').pop(), b: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true, result: { message_id: 5 } })); }
  if (url.includes('generativelanguage')) { if (st !== 200) return new Response('{}', { status: st });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ title: 'Тест Gemini', slug: 't', type: 'тест', tags: ['a'], summary: 's', next_step: 'n', use_for_me: 'u', post_draft: '', image_idea: '' }) }] } }] })); }
  if (url.includes('youtube.com/oembed')) return new Response(JSON.stringify({ title: 'Как я грейжу', author_name: 'qap' }));
  if (url.includes('threads.')) return new Response('<html><meta property="og:title" content="Мади (@qap)"><meta property="og:description" content="Тест LUT &amp; грейд"></html>');
  return new Response('<title>Page</title>', { headers: { 'content-type': 'text/html' } }); };
const env = { DB, BOT_TOKEN: 'x', WEBHOOK_SECRET: 's', AI: { run: async () => ({ response: { title: 'Через Workers', slug: 'w', type: 'учёба', tags: [], summary: '', next_step: '', use_for_me: '', post_draft: '', image_idea: '' } }) } };
const waits = []; const ctx = { waitUntil: (p) => waits.push(p) }; const flush = async () => { while (waits.length) await waits.shift(); };
const w = (await import(P + '/src/index.js')).default;
const post = async (u) => { await w.fetch(new Request('https://x/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify(u) }), env, ctx); await flush(); };
const m = (id, text) => ({ message: { message_id: id, chat: { id: 1, type: 'private' }, from: { id: 1 }, text, date: 1 } });
await post(m(1, '/start')); await DB.prepare("INSERT INTO settings (key,value) VALUES ('gemini_api_key','\"AIza\"')").run();
await post(m(2, 'посмотри https://example.com'));
assert.equal((await DB.prepare('SELECT title FROM finds').first()).title, 'Тест Gemini');
st = 429; await post(m(3, 'ещё https://example.com'));
assert.equal((await DB.prepare('SELECT title FROM finds WHERE id=2').first()).title, 'Через Workers');
// /bind в теме форума → черновики идут в эту тему
const g = (id, text, thread) => ({ message: { message_id: id, chat: { id: -100, type: 'supergroup', is_forum: true }, from: { id: 1 }, text, date: 1, is_topic_message: true, message_thread_id: thread } });
calls.length = 0; await post(g(10, '/bind', 77));
assert.equal(calls.find(c => c.m === 'sendMessage').b.message_thread_id, 77);
const { sendDraft } = await import(P + '/src/analyze.js');
calls.length = 0; await sendDraft({ id: 1, draft: 'Пост', title: 't' });
const d = calls.find(c => c.m === 'sendMessage'); assert.equal(d.b.chat_id, -100); assert.equal(d.b.message_thread_id, 77);
const { readSpecial } = await import(P + '/src/analyze.js');
assert.match(await readSpecial('https://youtu.be/abc'), /Как я грейжу[\s\S]*Канал: qap/);
assert.match(await readSpecial('https://www.threads.net/@qap/post/1'), /Мади \(@qap\)[\s\S]*Тест LUT & грейд/);
assert.equal(await readSpecial('https://example.com'), null);
console.log('FINDS OK');
