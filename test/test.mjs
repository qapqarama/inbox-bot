import fs from 'node:fs';
import assert from 'node:assert/strict';
import { makeD1 } from './d1mock.mjs';
const P = process.argv[2] ?? process.cwd();
const schema = fs.readFileSync(P + '/schema.sql', 'utf8');
const DB = makeD1(schema);
const calls = [];
let geminiReply = null; let geminiStatus = 200;
let mid = 1000;
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    const body = JSON.parse(init.body);
    calls.push({ method, body });
    const res = method === 'sendMessage' ? { message_id: ++mid } : true;
    return new Response(JSON.stringify({ ok: true, result: res }));
  }
  if (url.includes('generativelanguage')) {
    if (geminiStatus !== 200) return new Response(JSON.stringify({ error: { message: 'quota' } }), { status: geminiStatus });
    const body = JSON.parse(init.body);
    calls.push({ method: 'GEMINI', prompt: body.contents[0].parts.at(-1).text });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(geminiReply) }] } }], usageMetadata: {} }));
  }
  throw new Error('unexpected fetch ' + url);
};
let aiCalls = 0;
const env = { DB, BOT_TOKEN: 'x', WEBHOOK_SECRET: 's', AI: { run: async (m, inp) => { aiCalls++; return { response: '```json\n{"tasks":[{"from":1,"title":"Fallback задача","due":"","remind":"","bucket":"week"}]}\n```' }; } } };
const waits = [];
const ctx = { waitUntil: (p) => waits.push(p) };
const flush = async () => { while (waits.length) await waits.shift(); };
const worker = (await import(P + '/src/index.js')).default;
const todo = await import(P + '/src/todo.js');
const post = async (u) => { await worker.fetch(new Request('https://x/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify(u) }), env, ctx); await flush(); };
const OWNER = 42, GROUP = -100777, THREAD = 5;
const now = Math.floor(Date.now() / 1000);

// owner
await post({ message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/start', date: now } });
await DB.prepare("INSERT INTO settings (key,value) VALUES ('gemini_api_key', '\"AIzaTEST\"')").run();
// bind topic
calls.length = 0;
await post({ message: { message_id: 2, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: '/tasks', is_topic_message: true, message_thread_id: THREAD, date: now } });
assert.ok(calls.find((c) => c.method === 'sendMessage' && c.body.message_thread_id === THREAD && c.body.text.includes('📋 Дела')), 'board posted in topic');
assert.ok(calls.find((c) => c.method === 'pinChatMessage'), 'pinned');
// ordinary todo → parsed immediately, message deleted
geminiReply = { tasks: [{ from: 1, title: 'Купить SSD', due: '', remind: '', bucket: 'week' }, { from: 1, title: 'Позвонить Ерлану', due: '', remind: '', bucket: 'today' }] };
calls.length = 0;
await post({ message: { message_id: 3, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: 'купить SSD\nпозвонить Ерлану', is_topic_message: true, message_thread_id: THREAD, date: now } });
assert.ok(calls.find((c) => c.method === 'GEMINI'), 'parsed now');
assert.ok(!calls.find((c) => c.method === 'setMessageReaction'));
assert.deepEqual(calls.find((c) => c.method === 'deleteMessages').body.message_ids, [3]);
assert.equal((await DB.prepare('SELECT count(*) c FROM todo_raw').first()).c, 0);
// message in other topic ignored
await post({ message: { message_id: 4, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: 'другое', is_topic_message: true, message_thread_id: 9, date: now } });
assert.equal((await DB.prepare('SELECT count(*) c FROM todo_raw').first()).c, 0);
assert.equal((await DB.prepare('SELECT count(*) c FROM todos').first()).c, 2);
// stranger ignored
await post({ message: { message_id: 6, chat: { id: GROUP, type: 'supergroup' }, from: { id: 7 }, text: 'спам', is_topic_message: true, message_thread_id: THREAD, date: now } });
assert.equal((await DB.prepare('SELECT count(*) c FROM todos').first()).c, 2);

// with time → also immediate, reminder = due
const tmr = todo.local(now + 86400).day;
geminiReply = { tasks: [{ from: 1, title: 'Отправить файлы клиенту', due: `${tmr} 15:00`, remind: '', bucket: 'today' }] };
calls.length = 0;
await post({ message: { message_id: 5, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: 'завтра в 15:00 отправить файлы', is_topic_message: true, message_thread_id: THREAD, date: now } });
let d = calls.find((c) => c.method === 'deleteMessages');
assert.deepEqual(d.body.message_ids, [5]);
let t = await DB.prepare("SELECT * FROM todos WHERE title='Отправить файлы клиенту'").first();
assert.equal(t.remind_at, t.due_at); assert.equal(t.due_has_time, 1);
assert.ok(calls.find((c) => c.method === 'editMessageText' && c.body.text.includes('Отправить файлы')), 'board updated');

// scheduled 10:00 local → nothing left to parse; morning plan sent
calls.length = 0;
const day = todo.local(now).day;
const at10 = todo.parseLocal(`${day} 10:00`).unix * 1000;
await worker.scheduled({ scheduledTime: at10 }, env, ctx); await flush();
assert.ok(!calls.find((c) => c.method === 'GEMINI'));
assert.equal((await DB.prepare("SELECT count(*) c FROM todos WHERE status='open'").first()).c, 3);
const plan = calls.find((c) => c.method === 'sendMessage' && c.body.chat_id === OWNER);
assert.ok(plan && plan.body.text.includes('План на сегодня') && plan.body.text.includes('Позвонить Ерлану'), 'morning plan');
// same tick again → no duplicate sweep
calls.length = 0;
await worker.scheduled({ scheduledTime: at10 }, env, ctx); await flush();
assert.ok(!calls.find((c) => c.method === 'GEMINI'));

// board grouping
const v = todo.boardView(await todo.openTodos(), now);
console.log(v.text); console.log(JSON.stringify(v.reply_markup));
assert.ok(v.text.indexOf('Позвонить') < v.text.indexOf('На неделе'));

// reminders: force remind time to past
await DB.prepare("UPDATE todos SET remind_at = ? WHERE title='Отправить файлы клиенту'").bind(now - 10).run();
calls.length = 0;
await worker.scheduled({ scheduledTime: Date.now() }, env, ctx); await flush();
const rem = calls.find((c) => c.method === 'sendMessage' && c.body.text.startsWith('⏰'));
assert.ok(rem, 'reminder sent'); assert.equal(rem.body.chat_id, OWNER);
calls.length = 0;
await worker.scheduled({ scheduledTime: Date.now() }, env, ctx); await flush();
assert.ok(!calls.find((c) => c.method === 'sendMessage' && c.body.text?.startsWith('⏰')), 'no double reminder');

// buttons: +1h then done
const id = (await DB.prepare("SELECT id FROM todos WHERE title='Отправить файлы клиенту'").first()).id;
const cb = async (data, message_id = 777) => post({ callback_query: { id: 'q', from: { id: OWNER }, data, message: { message_id, chat: { id: OWNER }, text: '⏰ x' } } });
await cb(`t:h:${id}`);
t = await DB.prepare('SELECT * FROM todos WHERE id=?').bind(id).first();
assert.equal(t.reminded, 0); assert.ok(t.remind_at > now + 3000);
await cb(`t:m:${id}`);
t = await DB.prepare('SELECT * FROM todos WHERE id=?').bind(id).first();
assert.equal(todo.local(t.remind_at).time, '10:00');
await cb(`t:d:${id}`);
t = await DB.prepare('SELECT * FROM todos WHERE id=?').bind(id).first();
assert.equal(t.status, 'done');

// fallback: gemini 429 → Workers AI
geminiStatus = 429;
calls.length = 0;
await post({ message: { message_id: 10, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/add что-то', date: now } });
assert.equal(aiCalls, 1);
assert.ok(await DB.prepare("SELECT * FROM todos WHERE title='Fallback задача'").first());
// both fail → raw kept as task
env.AI.run = async () => { throw new Error('down'); };
await post({ message: { message_id: 11, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/add сырое дело', date: now } });
assert.ok(await DB.prepare("SELECT * FROM todos WHERE title='сырое дело'").first(), 'never lose');
// /todo in private
calls.length = 0;
await post({ message: { message_id: 12, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/todo', date: now } });
assert.ok(calls.find((c) => c.method === 'sendMessage' && c.body.text.startsWith('<b>📋')));
// 21:00: separate digest is off; 19:00: one evening message with tasks + finds
calls.length = 0;
await worker.scheduled({ scheduledTime: todo.parseLocal(`${day} 21:00`).unix * 1000 }, env, ctx); await flush();
assert.ok(!calls.find((c) => c.method === 'sendMessage' && /INBOX за сегодня/.test(c.body.text)), 'no 21:00 digest');
await DB.prepare("INSERT INTO finds (kind,text,chat_id,message_id,status,type,title,created_at) VALUES ('link','x',42,1,'done','тест','Новый LUT-пак',?)").bind(now).run();
calls.length = 0;
await worker.scheduled({ scheduledTime: (todo.parseLocal(`${day} 19:00`).unix + 120) * 1000 }, env, ctx); await flush();
const eve = calls.filter((c) => c.method === 'sendMessage' && c.body.chat_id === OWNER);
assert.equal(eve.length, 1, 'one evening message');
assert.ok(eve[0].body.text.includes('Находки за день') && eve[0].body.text.includes('Новый LUT-пак'), 'finds in evening');
calls.length = 0;
await worker.scheduled({ scheduledTime: (todo.parseLocal(`${day} 19:00`).unix + 300) * 1000 }, env, ctx); await flush();
assert.ok(!calls.find((c) => c.method === 'sendMessage' && c.body.chat_id === OWNER), 'evening only once in window');

// edits by text
assert.deepEqual(todo.parseEditLine('1 сегодня'), { n: 1, op: 'move', when: 'today' });
assert.deepEqual(todo.parseEditLine('2 на пятницу'), { n: 2, op: 'move', when: 'dow', dow: 5 });
assert.deepEqual(todo.parseEditLine('2 на пт'), { n: 2, op: 'move', when: 'dow', dow: 5 });
assert.deepEqual(todo.parseEditLine('удали 3'), { n: 3, op: 'delete' });
assert.equal(todo.parseEditLine('2 — ролик по ACME').title, 'ролик по ACME');
assert.equal(todo.parseEditLine('3 банки краски купить'), null);
assert.equal(todo.parseEdits('1 сегодня\nкупить хлеб'), null, 'mixed → new tasks');
geminiStatus = 200;
const before = todo.boardOrder(await todo.openTodos(), Math.floor(Date.now() / 1000));
const last = before.at(-1);
calls.length = 0;
await post({ message: { message_id: 30, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: `${before.length} сегодня`, is_topic_message: true, message_thread_id: THREAD, date: now } });
assert.ok(!calls.find((c) => c.method === 'GEMINI'), 'edit needs no model');
assert.ok(calls.find((c) => c.method === 'deleteMessage' && c.body.message_id === 30));
assert.equal((await todo.getTodo(last.id)).bucket, 'today');
assert.equal(todo.boardOrder(await todo.openTodos(), Math.floor(Date.now() / 1000)).findIndex((t) => t.id === last.id) < before.length - 1 || before.length === 1, true);
const first = todo.boardOrder(await todo.openTodos(), Math.floor(Date.now() / 1000))[0];
await post({ message: { message_id: 31, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: '1 — Новое имя #acme', is_topic_message: true, message_thread_id: THREAD, date: now } });
assert.equal((await todo.getTodo(first.id)).title, 'Новое имя #acme');
await post({ message: { message_id: 32, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: 'удали 1', is_topic_message: true, message_thread_id: THREAD, date: now } });
assert.equal((await todo.getTodo(first.id)).status, 'deleted');

// done → undo button on board → undo
const tgt = todo.boardOrder(await todo.openTodos(), Math.floor(Date.now() / 1000))[0];
calls.length = 0;
await post({ callback_query: { id: 'q', from: { id: OWNER }, data: `t:d:${tgt.id}`, message: { message_id: 999, chat: { id: GROUP }, text: '📋' } } });
const ed = calls.filter((c) => c.method === 'editMessageText').at(-1);
const undoBtn = ed.body.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === `t:u:${tgt.id}`);
assert.ok(undoBtn, 'undo button');
assert.ok(ed.body.reply_markup.inline_keyboard.every((r) => r.length <= 4), '4 per row');
await post({ callback_query: { id: 'q', from: { id: OWNER }, data: undoBtn.callback_data, message: { message_id: 999, chat: { id: GROUP }, text: '📋' } } });
assert.equal((await todo.getTodo(tgt.id)).status, 'open');
await post({ callback_query: { id: 'q', from: { id: OWNER }, data: `t:d:${tgt.id}`, message: { message_id: 999, chat: { id: GROUP }, text: '📋' } } });
await post({ message: { message_id: 13, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/undo', date: now } });
assert.equal((await todo.getTodo(tgt.id)).status, 'open', '/undo');

// normalize edge: past remind
const n2 = todo.normalizeTodos({ tasks: [{ from: 1, title: 'x', due: '2020-01-01', remind: '', bucket: 'zzz' }] }, [{ text: 'x' }], now);
assert.equal(n2[0].remindAt, null); assert.equal(n2[0].bucket, 'later');
console.log('ALL OK');
