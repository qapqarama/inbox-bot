// Этап 1: «→ В дела» и «⏳ жду».
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { makeD1 } from './d1mock.mjs';
const P = process.argv[2] ?? process.cwd();
const DB = makeD1(fs.readFileSync(P + '/schema.sql', 'utf8'));
const calls = [];
let mid = 1000;
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    calls.push({ method, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: method === 'sendMessage' ? { message_id: ++mid } : true }));
  }
  throw new Error('unexpected fetch ' + url);
};
const env = { DB, BOT_TOKEN: 'x', WEBHOOK_SECRET: 's', AI: { run: async () => ({ response: '{}' }) } };
const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
const flush = async () => { while (waits.length) await waits.shift(); };
const worker = (await import(P + '/src/index.js')).default;
const todo = await import(P + '/src/todo.js');
const view = await import(P + '/src/view.js');
const post = async (u) => { await worker.fetch(new Request('https://x/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify(u) }), env, ctx); await flush(); };
const OWNER = 42, GROUP = -100777, THREAD = 5;
const now = Math.floor(Date.now() / 1000);
const inTopic = (id, text) => post({ message: { message_id: id, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text, is_topic_message: true, message_thread_id: THREAD, date: now } });
const board = () => [...calls].reverse().find((c) => (c.method === 'editMessageText' || c.method === 'sendMessage') && c.body.text?.startsWith('<b>📋'))?.body.text;

await post({ message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/start', date: now } });
await inTopic(2, '/tasks');

// --- pure helpers
assert.equal(todo.projectTag('#relight #acme', 'Релайт'), '#acme');
assert.equal(todo.projectTag('Acme релайт'), '#acme');
assert.equal(todo.projectTag('Цвет для Армана'), '#арман');
assert.equal(todo.projectTag('#cinema #color'), '');
assert.deepEqual(todo.parseEditLine('2 жду'), { n: 2, op: 'wait', note: null });
assert.deepEqual(todo.parseEditLine('2 жду правки от Армана'), { n: 2, op: 'wait', note: 'правки от Армана' });
assert.deepEqual(todo.parseEditLine('3 вернуть'), { n: 3, op: 'unwait' });
assert.deepEqual(todo.parseEditLine('3 не жду'), { n: 3, op: 'unwait' });

// --- find → todo
const f = await DB.prepare("INSERT INTO finds (kind,text,chat_id,message_id,status,type,title,tags,summary,next_step,use_for_me,created_at) VALUES ('text','x',42,10,'done','тест','Релайт в Acme','#acme #relight','s','Потестить релайт на двух шотах','u',?) RETURNING id").bind(now).first();
const card = view.findKeyboard({ id: f.id, status: 'done' });
assert.equal(card.inline_keyboard[0][0].callback_data, `f:${f.id}`);
assert.equal(card.inline_keyboard[0][0].text, '→ В дела');
calls.length = 0;
const cb = (data, message_id = 77, text = 'card') => post({ callback_query: { id: 'q', from: { id: OWNER }, data, message: { message_id, chat: { id: OWNER }, text } } });
await cb(`f:${f.id}`);
let t = await DB.prepare("SELECT * FROM todos WHERE src = ?").bind(`find:${f.id}`).first();
assert.equal(t.title, 'Потестить релайт на двух шотах #acme');
assert.equal(t.bucket, 'week');
assert.equal((await DB.prepare('SELECT todo_id FROM finds WHERE id=?').bind(f.id).first()).todo_id, t.id);
assert.ok(calls.find((c) => c.method === 'answerCallbackQuery' && c.body.text.includes('Добавил')));
assert.ok(calls.find((c) => c.method === 'editMessageText' && c.body.chat_id === OWNER && JSON.stringify(c.body.reply_markup).includes('✓ В делах')), 'card shows ✓ В делах');
assert.ok(board().includes('Потестить релайт'), 'board updated');
calls.length = 0;
await cb(`f:${f.id}`);
assert.ok(calls.find((c) => c.method === 'answerCallbackQuery' && c.body.text === 'Уже в делах.'));
assert.equal((await DB.prepare("SELECT count(*) c FROM todos").first()).c, 1);

// --- wait via text edit
await todo.insertTodo({ title: 'Скинуть драфт Арману', bucket: 'today', remindAt: now + 3600 });
// order: today: [Скинуть], week: [Потестить]
calls.length = 0;
await inTopic(3, '1 жду правки');
let w = await DB.prepare("SELECT * FROM todos WHERE title='Скинуть драфт Арману'").first();
assert.ok(w.wait_since >= now); assert.equal(w.wait_note, 'правки'); assert.equal(w.remind_at, null);
assert.ok(calls.find((c) => c.method === 'deleteMessage' && c.body.message_id === 3), 'edit message deleted');
let b = board();
assert.ok(b.includes('<b>⏳ Жду</b>'), 'wait section');
assert.ok(b.includes('<b>⚪️ На неделе</b>') && b.indexOf('⚪️ На неделе') < b.indexOf('⏳ Жду'), 'wait after week');
assert.ok(b.includes('Скинуть драфт Арману · <i>правки · 0 дн.</i>'));
// numbering: week item is 1, wait is 2
assert.equal(todo.boardOrder(await todo.openTodos(), now).map((x) => x.title)[1], 'Скинуть драфт Арману');

// waiting items never get due reminders
await DB.prepare("UPDATE todos SET remind_at = ? WHERE id = ?").bind(now - 10, w.id).run();
calls.length = 0;
assert.equal(await todo.sendDueReminders(), 0);

// morning nudge only on 3,6,9… days
const old = (d) => DB.prepare('UPDATE todos SET wait_since = ? WHERE id = ?').bind(now - d * 86400 - 60, w.id).run();
await old(3);
let open = await todo.openTodos();
let g = todo.groupTodos(open, now);
assert.deepEqual(todo.waitNudges(g.wait, now), ['⏳ 3 дн. ждёшь: Скинуть драфт Арману (правки) — пнуть?']);
await old(4); open = await todo.openTodos();
assert.equal(todo.waitNudges(todo.groupTodos(open, now).wait, now).length, 0);
await old(6);
calls.length = 0;
await todo.sendPlan('morning');
const plan = calls.find((c) => c.method === 'sendMessage' && c.body.chat_id === OWNER);
assert.ok(plan.body.text.includes('⏳ 6 дн. ждёшь: Скинуть драфт Арману'), 'nudge in morning plan');

// unwait → back to today
await inTopic(4, '2 вернуть');
w = await DB.prepare("SELECT * FROM todos WHERE id=?").bind(w.id).first();
assert.equal(w.wait_since, null); assert.equal(w.bucket, 'today');
assert.ok(!board().includes('⏳ Жду'));

// wait via reminder button
calls.length = 0;
await cb(`t:w:${w.id}`, 88, '⏰ Скинуть');
w = await DB.prepare("SELECT * FROM todos WHERE id=?").bind(w.id).first();
assert.ok(w.wait_since);
assert.ok(calls.find((c) => c.method === 'editMessageText' && c.body.message_id === 88 && c.body.text.startsWith('⏳ Жду:')));
// moving a waiting item clears wait
await inTopic(5, `${todo.boardOrder(await todo.openTodos(), now).findIndex((x) => x.id === w.id) + 1} завтра`);
w = await DB.prepare("SELECT * FROM todos WHERE id=?").bind(w.id).first();
assert.equal(w.wait_since, null); assert.ok(w.due_at);
console.log('STAGE1 OK');
