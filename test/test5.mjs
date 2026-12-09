// Этап 3: Mini App API и API для iPhone.
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { makeD1 } from './d1mock.mjs';
const P = process.argv[2] ?? process.cwd();
const DB = makeD1(fs.readFileSync(P + '/schema.sql', 'utf8'));
const calls = []; let mid = 1000; let gemini = [];
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    calls.push({ method, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: method === 'sendMessage' ? { message_id: ++mid } : true }));
  }
  if (url.includes('generativelanguage')) {
    const r = gemini.shift();
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }], usageMetadata: {} }));
  }
  throw new Error('unexpected fetch ' + url);
};
const BOT = '123:ABC';
const env = { DB, BOT_TOKEN: BOT, WEBHOOK_SECRET: 's', APP_TOKEN: 'tok_secret_123', AI: { run: async () => ({ response: '{}' }) } };
const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
const flush = async () => { while (waits.length) await waits.shift(); };
const worker = (await import(P + '/src/index.js')).default;
const todo = await import(P + '/src/todo.js');
const web = await import(P + '/src/webapp.js');
const tgPost = async (u) => { await worker.fetch(new Request('https://x/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify(u) }), env, ctx); await flush(); };
const OWNER = 42, GROUP = -100777, THREAD = 5;
const now = Math.floor(Date.now() / 1000);

function initData(userId, { token = BOT, authDate = now } = {}) {
  const p = new URLSearchParams({ query_id: 'AAA', user: JSON.stringify({ id: userId, first_name: 'M' }), auth_date: String(authDate) });
  const dcs = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', crypto.createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}
const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const res = await worker.fetch(new Request('https://x' + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  await flush();
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, ct, data: ct.includes('json') ? await res.json() : await res.text() };
};
const app = (path, opts = {}) => call('/app/api/' + path, { ...opts, headers: { 'x-telegram-init-data': initData(OWNER) } });

await tgPost({ message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/start', date: now } });
await DB.prepare("INSERT INTO settings (key,value) VALUES ('gemini_api_key', '\"AIzaTEST\"')").run();
await tgPost({ message: { message_id: 2, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: '/tasks', is_topic_message: true, message_thread_id: THREAD, date: now } });

// page
let r = await call('/app');
assert.equal(r.status, 200); assert.ok(r.ct.includes('text/html')); assert.ok(r.data.includes('telegram-web-app.js') && r.data.includes('/app/api/'));

// auth
assert.equal(await web.checkInitData(initData(OWNER), BOT).then((u) => u.id), OWNER);
assert.equal(await web.checkInitData(initData(OWNER, { token: '999:bad' }), BOT), null, 'wrong bot token');
assert.equal(await web.checkInitData(initData(OWNER, { authDate: now - 30 * 86400 }), BOT), null, 'too old');
assert.equal(await web.checkInitData(initData(OWNER).replace('M%22', 'X%22'), BOT), null, 'tampered');
assert.equal((await call('/app/api/todos')).status, 403);
assert.equal((await call('/app/api/todos', { headers: { 'x-telegram-init-data': initData(7) } })).status, 403, 'not owner');

// data
const id1 = await todo.insertTodo({ title: 'Скинуть драфт #арман', bucket: 'today' });
const id2 = await todo.insertTodo({ title: 'Купить SSD', bucket: 'week' });
const tmr = todo.parseLocal(todo.local(now + 86400).day + ' 15:00').unix;
const id3 = await todo.insertTodo({ title: 'Созвон с Cinematica #cinematica', bucket: 'week', dueAt: tmr, dueHasTime: true, remindAt: tmr });
r = await app('todos');
assert.equal(r.status, 200);
const byId = (d, id) => d.todos.find((t) => t.id === id);
assert.deepEqual({ ...byId(r.data, id1), }, { id: id1, title: 'Скинуть драфт', tag: '#арман', group: 'today', due: '', late: false, wait: null });
assert.equal(byId(r.data, id3).due, 'завтра 15:00');
assert.equal(r.data.link, 'https://t.me/qapinbox_bot/dela');

// done + reopen, board re-rendered
calls.length = 0;
r = await app(`todos/${id1}`, { method: 'POST', body: { op: 'done' } });
assert.ok(!byId(r.data, id1)); assert.equal(r.data.done[0].id, id1); assert.equal(r.data.done[0].tag, '#арман');
assert.ok(calls.find((c) => c.method === 'editMessageText' && c.body.text.startsWith('<b>📋')), 'board re-rendered');
r = await app(`todos/${id1}`, { method: 'POST', body: { op: 'reopen' } });
assert.equal(byId(r.data, id1).group, 'today');

// move to today keeps time, moves date
r = await app(`todos/${id3}`, { method: 'POST', body: { op: 'move', group: 'today' } });
const t3 = byId(r.data, id3);
assert.equal(t3.group, 'today'); assert.ok(t3.due.startsWith('сегодня 15:00'));
// move to later clears due
r = await app(`todos/${id3}`, { method: 'POST', body: { op: 'move', group: 'later' } });
assert.equal(byId(r.data, id3).group, 'later'); assert.equal(byId(r.data, id3).due, '');
// wait / unwait
r = await app(`todos/${id2}`, { method: 'POST', body: { op: 'move', group: 'wait' } });
assert.equal(byId(r.data, id2).group, 'wait'); assert.deepEqual(byId(r.data, id2).wait, { days: 0, note: '' });
r = await app(`todos/${id2}`, { method: 'POST', body: { op: 'move', group: 'week' } });
assert.equal(byId(r.data, id2).group, 'week'); assert.equal(byId(r.data, id2).wait, null);
// edit title + tag + group
r = await app(`todos/${id2}`, { method: 'POST', body: { op: 'edit', title: 'Купить SSD 2ТБ', tag: '#acme', group: 'today' } });
assert.deepEqual([byId(r.data, id2).title, byId(r.data, id2).tag, byId(r.data, id2).group], ['Купить SSD 2ТБ', '#acme', 'today']);
assert.equal((await DB.prepare('SELECT title FROM todos WHERE id=?').bind(id2).first()).title, 'Купить SSD 2ТБ #acme');
assert.equal((await app(`todos/${id2}`, { method: 'POST', body: { op: 'edit', title: 'x', tag: 'bad tag' } })).status, 400);
// delete
r = await app(`todos/${id2}`, { method: 'POST', body: { op: 'delete' } });
assert.ok(!byId(r.data, id2));
assert.equal((await app('todos/9999', { method: 'POST', body: { op: 'done' } })).status, 404);

// add from app: AI parse, tab bucket applied when no due
gemini = [{ tasks: [{ from: 1, title: 'Позвонить Ерлану', due: '', remind: '', bucket: 'later' }] }];
r = await app('todos', { method: 'POST', body: { text: 'позвонить Ерлану', group: 'today' } });
assert.equal(r.status, 200); assert.deepEqual(r.data.titles, ['Позвонить Ерлану']);
assert.equal(r.data.todos.find((t) => t.title === 'Позвонить Ерлану').group, 'today');

// iPhone API
assert.equal((await call('/api/today')).status, 403);
assert.equal((await call('/api/today', { headers: { authorization: 'Bearer wrong' } })).status, 403);
r = await call('/api/today', { headers: { authorization: 'Bearer tok_secret_123' } });
assert.equal(r.status, 200);
assert.ok(r.data.today.find((t) => t.title === 'Позвонить Ерлану' && typeof t.id === 'number'));
assert.ok(Array.isArray(r.data.week) && Array.isArray(r.data.wait) && Array.isArray(r.data.later));
assert.equal(typeof r.data.lateCount, 'number');
assert.equal(typeof r.data.counts.week, 'number');
gemini = [{ tasks: [{ from: 1, title: 'Забрать объектив', due: '', remind: '', bucket: 'today' }] }];
r = await call('/api/add', { method: 'POST', body: { text: 'забрать объектив' }, headers: { authorization: 'Bearer tok_secret_123' } });
assert.equal(r.status, 200); assert.equal(r.data.added, 1);
gemini = [{ tasks: [{ from: 1, title: 'Plain text дело', due: '', remind: '', bucket: 'today' }] }];
const raw = await worker.fetch(new Request('https://x/api/add', { method: 'POST', headers: { authorization: 'Bearer tok_secret_123', 'content-type': 'text/plain' }, body: 'plain text дело' }), env, ctx); await flush();
assert.equal(raw.status, 200);
assert.ok(await DB.prepare("SELECT * FROM todos WHERE title='Plain text дело'").first());

// board has «Открыть» link; menu button set once by cron
const lastBoard = [...calls].reverse().find((c) => c.body.text?.startsWith('<b>📋'));
assert.ok(JSON.stringify(lastBoard.body.reply_markup).includes('https://t.me/qapinbox_bot/dela'));
calls.length = 0;
await worker.scheduled({ scheduledTime: Date.now() }, env, ctx); await flush();
await worker.scheduled({ scheduledTime: Date.now() }, env, ctx); await flush();
const mb = calls.filter((c) => c.method === 'setChatMenuButton');
assert.equal(mb.length, 1); assert.equal(mb[0].body.chat_id, OWNER); assert.equal(mb[0].body.menu_button.web_app.url, 'https://inbox-bot.inbox-desk.workers.dev/app');
console.log('STAGE3 OK');
