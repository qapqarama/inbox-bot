// src/webapp.js — Mini App «Дела» и API для iPhone.
//   GET  /app                — страница Mini App (открывается внутри Telegram)
//   *    /app/api/…          — API Mini App; вход по подписи Telegram (initData), только хозяин
//   GET  /api/today          — для виджета Scriptable; вход по APP_TOKEN (заголовок Authorization)
//   POST /api/add {text}     — для Команды «Надиктуй дело»; тот же APP_TOKEN

import { kv, getDb } from './sdk.js';
import { openTodos, getTodo, groupTodos, local, renderBoard, addDirect, setWaiting, waitDays, parseLocal } from './todo.js';
import { TODO_DEFAULT_REMIND, APP_LINK } from './config.js';
import APP_HTML from './app_html.js';

const nowUnix = () => Math.floor(Date.now() / 1000);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(msg));
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Проверка initData Mini App (core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). → user или null */
export async function checkInitData(initData, botToken, maxAgeSec = 7 * 86400) {
  if (!initData || !botToken) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = await hmac('WebAppData', botToken);
  if (!safeEqual(hex(await hmac(secret, dcs)), hash)) return null;
  const age = nowUnix() - Number(p.get('auth_date') ?? 0);
  if (!(age >= -300 && age <= maxAgeSec)) return null;
  try { return JSON.parse(p.get('user') ?? 'null'); } catch { return null; }
}

// ---------- представление для клиента ----------
const TAG_RE = /\s*(#[\p{L}\p{N}_]+)\s*$/u;
export function splitTag(title) {
  const m = String(title).match(TAG_RE);
  return m ? { title: title.slice(0, m.index).trim(), tag: m[1].toLowerCase() } : { title, tag: '' };
}
function dueLabel(t, now) {
  if (!t.dueAt) return '';
  const d = local(t.dueAt), n = local(now);
  const day = d.day === n.day ? 'сегодня' : d.day === local(now + 86400).day ? 'завтра' : d.dm;
  return t.dueHasTime ? `${day} ${d.time}` : day;
}
export function appView(todos, done, now) {
  const g = groupTodos(todos, now);
  const out = [];
  for (const [group, list] of Object.entries(g)) {
    for (const t of list) {
      const { title, tag } = splitTag(t.title);
      out.push({
        id: t.id, title, tag, group,
        due: dueLabel(t, now), late: !!(t.dueAt && t.dueAt < now),
        wait: t.waitSince ? { days: waitDays(t, now), note: t.waitNote ?? '' } : null,
      });
    }
  }
  return { now, todos: out, done: done.map((t) => ({ id: t.id, ...splitTag(t.title) })), link: APP_LINK };
}
async function doneToday(now) {
  const start = parseLocal(local(now).day).unix;
  const r = await getDb().prepare("SELECT * FROM todos WHERE status = 'done' AND done_at >= ? ORDER BY done_at DESC LIMIT 30").bind(start).all();
  return (r.results ?? []).map((x) => ({ id: x.id, title: x.title }));
}
async function snapshot() {
  const now = nowUnix();
  return appView(await openTodos(), await doneToday(now), now);
}

// ---------- изменения ----------
const db = () => getDb();
export async function applyOp(id, body, now = nowUnix()) {
  const t = await getTodo(id);
  if (!t) return { error: 'Этого дела уже нет.', status: 404 };
  const op = body?.op;
  if (op === 'done') {
    await db().prepare("UPDATE todos SET status = 'done', done_at = ? WHERE id = ?").bind(now, id).run();
    await kv.set('todo_last_done', { id, at: now });
  } else if (op === 'reopen') {
    await db().prepare("UPDATE todos SET status = 'open', done_at = NULL WHERE id = ?").bind(id).run();
  } else if (op === 'delete') {
    await db().prepare("UPDATE todos SET status = 'deleted', done_at = ? WHERE id = ?").bind(now, id).run();
  } else if (op === 'move') {
    const g = body.group;
    if (g === 'wait') { if (!t.waitSince) await setWaiting(id, true, body.note ?? null, now); }
    else if (['today', 'week', 'later'].includes(g)) {
      if (t.waitSince) await setWaiting(id, false, null, now);
      let dueAt = null, remind = null;
      // «Сегодня» с датой: переносим срок на сегодня, время сохраняем.
      if (g === 'today' && t.dueAt) {
        dueAt = parseLocal(`${local(now).day} ${t.dueHasTime ? local(t.dueAt).time : '00:00'}`).unix;
        remind = t.dueHasTime && dueAt > now ? dueAt : null;
      }
      await db().prepare('UPDATE todos SET bucket = ?, due_at = ?, due_has_time = ?, remind_at = ?, reminded = 0 WHERE id = ?')
        .bind(g, dueAt, dueAt && t.dueHasTime ? 1 : 0, remind, id).run();
    } else return { error: 'Неизвестный раздел.', status: 400 };
  } else if (op === 'edit') {
    const title = String(body.title ?? '').trim().replace(/\s+/g, ' ').slice(0, 190);
    const tag = String(body.tag ?? '').trim().toLowerCase();
    if (!title) return { error: 'Пустой текст.', status: 400 };
    if (tag && !/^#[\p{L}\p{N}_]+$/u.test(tag)) return { error: 'Тег вида #проект.', status: 400 };
    await db().prepare('UPDATE todos SET title = ? WHERE id = ?').bind(tag ? `${title} ${tag}` : title, id).run();
    if (body.group && body.group !== groupOf(t, now)) return applyOp(id, { op: 'move', group: body.group }, now);
  } else return { error: 'Неизвестное действие.', status: 400 };
  return { ok: true };
}
function groupOf(t, now) {
  const g = groupTodos([t], now);
  return Object.keys(g).find((k) => g[k].length);
}

/** Добавить текстом (как в теме: сроки и теги понимает модель). group — вкладка, если срока нет. */
async function addText(text, group) {
  const clean = String(text ?? '').trim().slice(0, 500);
  if (!clean) return { error: 'Пустой текст.', status: 400 };
  const items = await addDirect(clean, { bucket: ['today', 'week', 'later'].includes(group) ? group : null });
  return { ok: true, added: items.length, titles: items.map((x) => x.title) };
}

// ---------- маршруты ----------
async function ownerOk(user) {
  const owner = await kv.get('owner_id');
  return !!(owner && user && user.id === owner);
}

export async function handleApp(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/app' || path === '/app/') {
    return new Response(APP_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-frame-options': 'ALLOWALL' } });
  }

  if (path.startsWith('/app/api/')) {
    const user = await checkInitData(request.headers.get('x-telegram-init-data'), env.BOT_TOKEN);
    if (!(await ownerOk(user))) return json({ error: 'Открой «Дела» из Telegram (только для хозяина бота).' }, 403);
    const rest = path.slice('/app/api/'.length);
    if (rest === 'todos' && request.method === 'GET') return json(await snapshot());
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (rest === 'todos' && request.method === 'POST') {
      const r = await addText(body.text, body.group);
      return r.error ? json(r, r.status) : json({ ...r, ...(await snapshot()) });
    }
    const m = rest.match(/^todos\/(\d+)$/);
    if (m && request.method === 'POST') {
      const r = await applyOp(Number(m[1]), body);
      if (r.error) return json(r, r.status);
      await renderBoard();
      return json(await snapshot());
    }
    return json({ error: 'not found' }, 404);
  }

  if (path === '/api/today' || path === '/api/add') {
    const auth = request.headers.get('authorization') ?? '';
    const token = auth.replace(/^Bearer\s+/i, '');
    if (!env.APP_TOKEN || !token || !safeEqual(token, env.APP_TOKEN)) return json({ error: 'forbidden' }, 403);
    if (path === '/api/today' && request.method === 'GET') {
      const now = nowUnix();
      const v = appView(await openTodos(), [], now);
      const pick = (g) => v.todos.filter((t) => t.group === g);
      const brief = (t) => ({ id: t.id, title: t.title, tag: t.tag, due: t.due, late: t.late });
      const n = local(now);
      const today = pick('today');
      const week = pick('week');
      const wait = pick('wait');
      const later = pick('later');
      return json({
        updated: `${n.dm} ${n.time}`,
        today: today.slice(0, 8).map(brief),
        week: week.slice(0, 8).map(brief),
        wait: wait.slice(0, 5).map((t) => ({ id: t.id, title: t.title, tag: t.tag, days: t.wait?.days ?? 0, note: t.wait?.note ?? '' })),
        later: later.slice(0, 5).map((t) => ({ id: t.id, title: t.title, tag: t.tag })),
        lateCount: [...today, ...week].filter((t) => t.late).length,
        counts: { today: today.length, week: week.length, wait: wait.length, later: later.length },
        link: APP_LINK,
      });
    }
    if (path === '/api/add' && request.method === 'POST') {
      const ct = request.headers.get('content-type') ?? '';
      const text = ct.includes('json') ? (await request.json().catch(() => ({}))).text : await request.text();
      const r = await addText(text, null);
      return r.error ? json(r, r.status) : json(r);
    }
    return json({ error: 'not found' }, 404);
  }
  return null;
}
