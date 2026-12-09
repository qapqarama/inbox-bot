// src/todo.js — ДЕЛА.
// Ты пишешь дела сообщениями в тему «✅ Дела» форума. Бот:
//  • сразу разбирает сообщение в список и удаляет его из темы;
//  • держит в теме закреплённый список «📋 Дела» с кнопками «✅»;
//  • напоминает в личку ко времени; в TODO_SWEEP_TIMES (10:00 и 19:00) — план на день / что осталось,
//    заодно добирает то, что не разобралось сразу (страховка).

import { api, kv, cache, getDb } from './sdk.js';
import { geminiJSON } from './gemini.js';
import { workersJSON } from './workersai.js';
import { TZ_OFFSET_HOURS, TODO_SWEEP_TIMES, TODO_DEFAULT_REMIND, FALLBACK_WORKERS_AI, APP_LINK, APP_URL } from './config.js';
import { esc } from './util.js';
import { mediaOf, transcribe } from './voice.js';

const SHIFT = TZ_OFFSET_HOURS * 3600;
const nowUnix = () => Math.floor(Date.now() / 1000);
const DOW = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const BUCKETS = ['today', 'week', 'later'];

// ---------- время ----------
export function local(unix) {
  const d = new Date((unix + SHIFT) * 1000);
  const iso = d.toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16), dow: d.getUTCDay(), dm: `${iso.slice(8, 10)}.${iso.slice(5, 7)}` };
}
/** 'YYYY-MM-DD' или 'YYYY-MM-DD HH:MM' (время Алматы) → unix */
export function parseLocal(s) {
  const m = String(s ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const unix = Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0) / 1000 - SHIFT;
  return Number.isFinite(unix) ? { unix, hasTime: !!m[4] } : null;
}
const endOfLocalDay = (unix) => Math.floor((unix + SHIFT) / 86400) * 86400 - SHIFT + 86400 - 1;
function atLocalTime(dayUnix, hhmm) {
  const { day } = local(dayUnix);
  return parseLocal(`${day} ${hhmm}`).unix;
}
function fmtDue(t, now) {
  if (!t.dueAt) return '';
  const d = local(t.dueAt), n = local(now);
  const tomorrow = local(now + 86400).day;
  const dayLabel = d.day === n.day ? 'сегодня' : d.day === tomorrow ? 'завтра' : d.dm;
  return t.dueHasTime ? `${dayLabel} ${d.time}` : dayLabel;
}

// ---------- база ----------
const row = (r) => r && ({ id: r.id, title: r.title, bucket: r.bucket, dueAt: r.due_at, dueHasTime: !!r.due_has_time, remindAt: r.remind_at, reminded: !!r.reminded, status: r.status, createdAt: r.created_at, waitSince: r.wait_since ?? null, waitNote: r.wait_note ?? null, doneAt: r.done_at ?? null });
const db = () => getDb();

export async function openTodos() {
  const r = await db().prepare("SELECT * FROM todos WHERE status = 'open' ORDER BY COALESCE(due_at, 9999999999), id").all();
  return (r.results ?? []).map(row);
}
export async function getTodo(id) { return row(await db().prepare('SELECT * FROM todos WHERE id = ?').bind(id).first()); }

export async function insertTodo(t) {
  const r = await db().prepare('INSERT INTO todos (title, bucket, due_at, due_has_time, remind_at, src, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(t.title, t.bucket, t.dueAt ?? null, t.dueHasTime ? 1 : 0, t.remindAt ?? null, t.src ?? null, nowUnix()).first();
  return r?.id ?? null;
}

// ---------- находка → дело ----------
const PROJECT_TAGS = [['#арман', /арман/i], ['#cinematica', /cinematica|синематик/i], ['#acme', /(^|[^a-z])acme([^a-z]|$)|экми/i]];
/** Тег проекта по тексту (только явные проекты). Чистая функция. */
export function projectTag(...texts) {
  const s = texts.filter(Boolean).join(' ');
  return PROJECT_TAGS.find(([, re]) => re.test(s))?.[0] ?? '';
}
/** Дело из находки: «Шаг» (или заголовок) + тег проекта. Возвращает id дела. */
export async function addFromFind(f) {
  let title = String(f.nextStep || f.title || f.text || `Находка #${f.id}`).trim().replace(/\s+/g, ' ');
  if (title.length > 160) title = title.slice(0, 157) + '…';
  const tag = projectTag(f.tags, f.title, f.nextStep);
  if (tag && !title.toLowerCase().includes(tag)) title += ` ${tag}`;
  const id = await insertTodo({ title, bucket: 'week', src: `find:${f.id}` });
  await renderBoard();
  return id;
}

// ---------- тема «Дела» ----------
export async function getTopic() { return kv.get('todo_topic'); }
export function topicOf(message) { return message.is_topic_message ? message.message_thread_id : null; }

export async function bindTopic(message) {
  const topic = { chatId: message.chat.id, threadId: topicOf(message) };
  await kv.set('todo_topic', topic);
  await kv.delete('todo_board');
  await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }).catch(() => {});
  await renderBoard({ fresh: true });
}

/** Сообщение хозяина в теме «Дела». */
export async function captureTodo(message) {
  let text = (message.text ?? message.caption ?? '').trim();
  const media = !text ? mediaOf(message) : null;
  if (media) {
    // Голосовое/кружок: расшифровываем и дальше как обычный текст (сообщение потом удалится).
    const r = await transcribe(media);
    if (!r.ok) {
      await api.sendMessage({ chat_id: message.chat.id, ...(topicOf(message) ? { message_thread_id: topicOf(message) } : {}), text: `🎙 ${r.error}`, reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } }).catch(() => {});
      return;
    }
    text = r.text;
  }
  if (!text) return;
  if (/^\/undo(@\w+)?$/i.test(text)) {
    await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }).catch(() => {});
    await undoLast();
    return;
  }
  // «1 сегодня», «2 на пятницу», «удали 3», «2 — новый текст»: правим список, а не добавляем.
  const edits = parseEdits(text);
  if (edits) {
    await applyEdits(edits);
    await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }).catch(() => {});
    await renderBoard();
    return;
  }
  const r = await db().prepare('INSERT INTO todo_raw (chat_id, message_id, text, created_at) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(message.chat.id, message.message_id, text, message.date ?? nowUnix()).first();
  return sweep({ ids: [r.id] });
}

// ---------- разбор ----------
const TODO_SYSTEM = `Ты помощник Мади, ведёшь его список дел. Он пишет дела короткими сообщениями,
иногда несколько в одном (по строкам). Превращаешь их в аккуратные задачи.
Правила:
- title: коротко, с глагола, по-русски, до 80 знаков. Не теряй смысл и детали (имена, суммы).
- Одно сообщение может дать несколько задач; мусор/не-задачи пропускай.
- due: срок, если он назван или явно следует («завтра», «в пятницу», «до 15-го»): "YYYY-MM-DD" или "YYYY-MM-DD HH:MM". Не выдумывай. Нет срока — "".
- remind: когда напомнить, "YYYY-MM-DD HH:MM". Если сказано «напомни…/через 2 часа/в 15:00» — ставь это время. Иначе "".
- bucket: "today" (сегодня/срочно), "week" (на этой неделе), "later" (когда-нибудь).
- Если явно назван проект или клиент (Арман, Cinematica, Acme и т.п.), добавь в конец title один тег: #арман, #cinematica, #acme. Нет явного проекта — без тега, не выдумывай.
Всё время — Алматы.`;
const TODO_HINT = `Ответь JSON: {"tasks":[{"from": номер сообщения, "title": string, "due": string, "remind": string, "bucket": "today"|"week"|"later"}]}`;

export function buildTodoPrompt(rows, now) {
  const n = local(now);
  return `Сейчас: ${n.day} ${n.time}, ${DOW[n.dow]}.\n\nСообщения:\n${rows.map((r, i) => `[${i + 1}] ${r.text}`).join('\n')}\n\n${TODO_HINT}`;
}

/** Ответ модели → задачи. Чистая функция (её проверяют тесты). */
export function normalizeTodos(json, rows, now) {
  const out = [];
  for (const x of Array.isArray(json?.tasks) ? json.tasks : []) {
    const title = String(x?.title ?? '').trim().slice(0, 200);
    if (!title) continue;
    const due = parseLocal(x.due);
    let remind = parseLocal(x.remind)?.unix ?? null;
    if (!remind && due) remind = due.hasTime ? due.unix : atLocalTime(due.unix, TODO_DEFAULT_REMIND);
    if (remind && remind < now) remind = due && due.unix < now - 86400 ? null : now + 60;
    let bucket = BUCKETS.includes(x.bucket) ? x.bucket : 'later';
    const src = rows[Number(x.from) - 1]?.text ?? null;
    out.push({ title, bucket, dueAt: due?.unix ?? null, dueHasTime: !!due?.hasTime, remindAt: remind, src });
  }
  return out;
}

async function parseTodos(rows, now) {
  const prompt = buildTodoPrompt(rows, now);
  let r = await geminiJSON(TODO_SYSTEM, prompt, { timeoutMs: 15000 });
  if (!r.ok && FALLBACK_WORKERS_AI) r = await workersJSON(TODO_SYSTEM, prompt);
  const tasks = r.ok ? normalizeTodos(r.json, rows, now) : [];
  // Модель не ответила или потеряла сообщения — ничего не теряем: кладём как есть.
  if (!r.ok || !tasks.length) return rows.map((x) => ({ title: x.text.slice(0, 200), bucket: 'later', src: x.text }));
  return tasks;
}

/** Забрать дела из темы в список. ids — только эти сообщения (срочные). */
export async function sweep({ ids = null } = {}) {
  const q = ids
    ? db().prepare(`SELECT * FROM todo_raw WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).bind(...ids)
    : db().prepare('SELECT * FROM todo_raw ORDER BY id');
  const rows = (await q.all()).results ?? [];
  if (!rows.length) return { added: 0 };
  const now = nowUnix();
  const items = await parseTodos(rows, now);
  for (const t of items) await insertTodo(t);
  await db().prepare(`DELETE FROM todo_raw WHERE id IN (${rows.map(() => '?').join(',')})`).bind(...rows.map((r) => r.id)).run();

  // Чистим тему (боту нужно право «Удалять сообщения»).
  const byChat = {};
  for (const r of rows) (byChat[r.chat_id] ??= []).push(r.message_id);
  let cleanFailed = false;
  for (const [chatId, mids] of Object.entries(byChat)) {
    await api.deleteMessages({ chat_id: Number(chatId), message_ids: mids }).catch(() => { cleanFailed = true; });
  }
  await kv.set('todo_clean_failed', cleanFailed);
  await renderBoard();
  return { added: items.length };
}

// ---------- список ----------
export function groupTodos(todos, now) {
  const eod = endOfLocalDay(now);
  const g = { today: [], week: [], wait: [], later: [] };
  for (const t of todos) {
    if (t.waitSince) g.wait.push(t);
    else if (t.dueAt ? t.dueAt <= eod : t.bucket === 'today') g.today.push(t);
    else if (t.dueAt ? t.dueAt <= eod + 6 * 86400 : t.bucket === 'week') g.week.push(t);
    else g.later.push(t);
  }
  return g;
}

/** Порядок дел, как в списке (номера 1, 2, 3…). */
export function boardOrder(todos, now) {
  const g = groupTodos(todos, now);
  return [...g.today, ...g.week, ...g.wait, ...g.later];
}

const BOARD_TAG_RE = /\s*(#[\p{L}\p{N}_]+)\s*$/u;
function fmtTitle(title) {
  const m = String(title).match(BOARD_TAG_RE);
  if (!m) return esc(title);
  const base = title.slice(0, m.index).trim();
  return base ? `${esc(base)} <code>${esc(m[1].toLowerCase())}</code>` : `<code>${esc(m[1].toLowerCase())}</code>`;
}

export function boardView(todos, now, { footer = true, cleanFailed = false, undo = null } = {}) {
  const g = groupTodos(todos, now);
  const n = local(now);
  const lines = [`<b>📋 Дела</b>  <code>${n.dm} · ${n.time}</code>`];
  const lateCount = [...g.today, ...g.week].filter((t) => t.dueAt && t.dueAt < now).length;
  const total = g.today.length + g.week.length + g.wait.length + g.later.length;
  if (total) {
    const stats = [];
    if (lateCount) stats.push(`🔴 ${lateCount} просрочено`);
    if (g.today.length) stats.push(`🟠 ${g.today.length} сегодня`);
    if (g.week.length) stats.push(`⚪️ ${g.week.length} нед`);
    if (g.wait.length) stats.push(`⏳ ${g.wait.length}`);
    if (g.later.length) stats.push(`▪️ ${g.later.length}`);
    if (stats.length) lines.push(stats.join(' · '));
  }

  const order = [];
  if (g.today.length) {
    const block = ['<b>🟠 Сегодня</b>'];
    for (const t of g.today) {
      order.push(t);
      const due = fmtDue(t, now);
      const late = t.dueAt && t.dueAt < now;
      block.push(`${late ? '🔴 ' : ''}<code>${order.length}</code> ${fmtTitle(t.title)}${due ? ` · <i>${due}</i>` : ''}`);
    }
    lines.push('', `<blockquote>${block.join('\n')}</blockquote>`);
  }

  if (g.week.length) {
    lines.push('', '<b>⚪️ На неделе</b>');
    for (const t of g.week) {
      order.push(t);
      const due = fmtDue(t, now);
      const late = t.dueAt && t.dueAt < now;
      lines.push(`${late ? '🔴 ' : ''}<code>${order.length}</code> ${fmtTitle(t.title)}${due ? ` · <i>${due}</i>` : ''}`);
    }
  }

  if (g.wait.length) {
    lines.push('', '<b>⏳ Жду</b>');
    for (const t of g.wait) {
      order.push(t);
      const note = t.waitNote ? `${esc(t.waitNote)} · ` : '';
      lines.push(`<code>${order.length}</code> ${fmtTitle(t.title)} · <i>${note}${waitDays(t, now)} дн.</i>`);
    }
  }

  if (g.later.length) {
    const block = [`<b>▪️ Потом (${g.later.length})</b>`];
    for (const t of g.later) {
      order.push(t);
      block.push(`<code>${order.length}</code> ${fmtTitle(t.title)}`);
    }
    lines.push('', `<blockquote expandable>${block.join('\n')}</blockquote>`);
  }

  if (!order.length) lines.push('', '<blockquote>Список чист. Пиши или надиктуй сюда дело — сразу попадёт в доску.</blockquote>');
  if (footer && order.length) lines.push('', `<i>Пиши или надиктуй · правки: «1 сегодня», «2 жду», «удали 3»</i>`);
  if (cleanFailed) lines.push('⚠️ <i>Не смог удалить сообщения: дай мне право «Удалять сообщения».</i>');
  const btns = order.slice(0, 40).map((t, i) => ({ text: `✓ ${i + 1}`, callback_data: `t:d:${t.id}` }));
  const rows = [];
  for (let i = 0; i < btns.length; i += 4) rows.push(btns.slice(i, i + 4));
  if (undo) rows.push([{ text: `↩️ Вернуть: ${undo.title.slice(0, 30)}`, callback_data: `t:u:${undo.id}` }]);
  if (APP_LINK) rows.push([{ text: '📱 Открыть «Дела»', url: APP_LINK }]);
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows }, count: order.length, today: g.today, order };
}

/** Обновить закреплённый список в теме. */
export async function renderBoard({ fresh = false } = {}) {
  const topic = await getTopic();
  if (!topic) return;
  const now = nowUnix();
  const v = boardView(await openTodos(), now, { cleanFailed: !!(await kv.get('todo_clean_failed')), undo: await recentDone(now) });
  const payload = { text: v.text, parse_mode: 'HTML', reply_markup: v.reply_markup, link_preview_options: { is_disabled: true } };
  const boardId = fresh ? null : await kv.get('todo_board');
  if (boardId) {
    try {
      await api.editMessageText({ chat_id: topic.chatId, message_id: boardId, ...payload });
      return;
    } catch (e) {
      if (String(e.description ?? '').includes('not modified')) return;
    }
  }
  const sent = await api.sendMessage({ chat_id: topic.chatId, ...(topic.threadId ? { message_thread_id: topic.threadId } : {}), ...payload });
  await kv.set('todo_board', sent.message_id);
  await api.pinChatMessage({ chat_id: topic.chatId, message_id: sent.message_id, disable_notification: true }).catch(() => {});
}

/** Список в личку (/todo). */
export async function sendBoardTo(chatId) {
  const v = boardView(await openTodos(), nowUnix(), { footer: false });
  await api.sendMessage({ chat_id: chatId, text: v.text, parse_mode: 'HTML', reply_markup: v.reply_markup });
}

/** Добавить дело прямо из лички: /add купить SSD завтра */
export async function addDirect(text, { bucket = null } = {}) {
  const now = nowUnix();
  const items = await parseTodos([{ text }], now);
  for (const t of items) await insertTodo(bucket && !t.dueAt ? { ...t, bucket } : t);
  await renderBoard();
  return items;
}

// ---------- напоминания ----------
const remindKeyboard = (id) => ({ inline_keyboard: [[
  { text: '✅ Сделано', callback_data: `t:d:${id}` },
  { text: '⏱ +1 час', callback_data: `t:h:${id}` },
  { text: '🌅 Завтра', callback_data: `t:m:${id}` },
], [{ text: '⏳ Жду ответа', callback_data: `t:w:${id}` }]] });

export async function sendDueReminders() {
  const owner = await kv.get('owner_id');
  if (!owner) return 0;
  const now = nowUnix();
  const r = await db().prepare("SELECT * FROM todos WHERE status = 'open' AND wait_since IS NULL AND reminded = 0 AND remind_at IS NOT NULL AND remind_at <= ? ORDER BY remind_at LIMIT 20").bind(now).all();
  const list = (r.results ?? []).map(row);
  for (const t of list) {
    await db().prepare('UPDATE todos SET reminded = 1 WHERE id = ?').bind(t.id).run();
    const due = fmtDue(t, now);
    await api.sendMessage({ chat_id: owner, text: `⏰ <b>${esc(t.title)}</b>${due ? `\nСрок: ${due}` : ''}`, parse_mode: 'HTML', reply_markup: remindKeyboard(t.id) }).catch((e) => console.error('remind', e?.message));
  }
  return list.length;
}

/** Утренний план / вечерний итог в личку. */
export async function sendPlan(kind) {
  const owner = await kv.get('owner_id');
  if (!owner) return;
  const now = nowUnix();
  const g = groupTodos(await openTodos(), now);
  const extra = kind === 'evening' ? await eveningExtra() : [];
  if (!g.today.length && kind === 'evening' && !extra.length) return;
  const n = local(now);
  const head = kind === 'morning'
    ? (g.today.length ? `🟠 <b>План на сегодня</b>  <code>${n.dm} · ${g.today.length}</code>` : `⚪️ <b>План на сегодня</b>  <code>${n.dm}</code>\nНа сегодня дел нет.`)
    : `▪️ <b>Осталось на сегодня</b>  <code>${g.today.length}</code>`;
  const lines = [head, ...g.today.slice(0, 15).map((t, i) => `${t.dueAt && t.dueAt < now ? '🔴 ' : ''}<code>${i + 1}</code> ${fmtTitle(t.title)}${t.dueAt ? ` · <i>${fmtDue(t, now)}</i>` : ''}`)];
  if (kind === 'morning' && g.week.length) lines.push('', `⚪️ На неделе ещё <code>${g.week.length}</code>.`);
  if (kind === 'morning') {
    const nudge = waitNudges(g.wait, now);
    if (nudge.length) lines.push('', ...nudge);
  }
  if (kind === 'evening' && g.today.length) lines.push('', '<i>Что не успел — завтра будет снова в «Сегодня».</i>');
  if (kind === 'evening' && !g.today.length) lines.splice(0, lines.length, '▪️ <b>Вечер</b> · дела на сегодня закрыты ✓');
  lines.push(...extra);
  await api.sendMessage({ chat_id: owner, text: lines.join('\n'), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
}

// ---------- кнопки ----------
export async function onTodoCallback(query, answer) {
  const [, act, rawId] = String(query.data).split(':');
  const t = await getTodo(Number(rawId));
  if (!t) return answer('Этого дела уже нет.');
  const msg = query.message;
  const now = nowUnix();
  if (act === 'u') {
    await db().prepare("UPDATE todos SET status = 'open', done_at = NULL WHERE id = ?").bind(t.id).run();
    await kv.delete('todo_last_done');
    await answer('↩️ Вернул в список');
    await renderBoard();
    return;
  }
  if (act === 'd') {
    if (t.status !== 'open') return answer('Уже закрыто.');
    await db().prepare("UPDATE todos SET status = 'done', done_at = ? WHERE id = ?").bind(now, t.id).run();
    await kv.set('todo_last_done', { id: t.id, at: now });
    await answer('✅ Готово. Передумал — «↩️ Вернуть» под списком.');
  } else if (act === 'w') {
    if (t.status !== 'open') return answer('Уже закрыто.');
    await setWaiting(t.id, true, null, now);
    await answer('⏳ Перенёс в «Жду». Напомню через 3 дня, если не вернёшь.');
  } else if (act === 'h') {
    await db().prepare('UPDATE todos SET remind_at = ?, reminded = 0 WHERE id = ?').bind(now + 3600, t.id).run();
    await answer('Напомню через час');
  } else if (act === 'm') {
    const at = atLocalTime(now + 86400, TODO_DEFAULT_REMIND);
    await db().prepare("UPDATE todos SET remind_at = ?, reminded = 0, bucket = CASE WHEN due_at IS NULL THEN 'today' ELSE bucket END, due_at = CASE WHEN due_at IS NOT NULL AND due_at < ? THEN ? ELSE due_at END WHERE id = ?").bind(at, at, at, t.id).run();
    await answer(`Напомню завтра в ${TODO_DEFAULT_REMIND}`);
  } else return answer();

  const boardId = await kv.get('todo_board');
  const isBoard = msg && boardId === msg.message_id;
  if (msg && !isBoard) {
    const label = act === 'd' ? '✅' : act === 'w' ? '⏳ Жду:' : act === 'h' ? '⏱ +1 час:' : '🌅 Завтра:';
    // Личный список (/todo) перерисовываем, напоминание — заменяем строкой.
    if (msg.text?.startsWith('📋')) {
      const v = boardView(await openTodos(), now, { footer: false });
      await api.editMessageText({ chat_id: msg.chat.id, message_id: msg.message_id, text: v.text, parse_mode: 'HTML', reply_markup: v.reply_markup }).catch(() => {});
    } else {
      await api.editMessageText({ chat_id: msg.chat.id, message_id: msg.message_id, text: `${label} ${esc(t.title)}`, parse_mode: 'HTML' }).catch(() => {});
    }
  }
  await renderBoard();
}

// ---------- расписание (cron каждые 5 минут) ----------
export async function todoTick(scheduledMs) {
  const { day, time } = local(Math.floor(scheduledMs / 1000));
  // Окно 10 минут: если cron чуть сдвинется, план всё равно уйдёт (и только один раз).
  const mins = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);
  const idx = TODO_SWEEP_TIMES.findIndex((t) => mins(time) >= mins(t) && mins(time) < mins(t) + 10);
  if (idx >= 0 && (await cache.add(`sweep:${day}:${TODO_SWEEP_TIMES[idx]}`, 1, { ttl: 3 * 86400 }))) {
    await sweep();
    await sendPlan(idx === 0 ? 'morning' : 'evening');
  }
  await sendDueReminders();
  await ensureMenuButton().catch((e) => console.error('menu button', e?.description ?? e?.message));
}

// ---------- вечер: дела + находки дня одним сообщением ----------
let eveningHook = null;
/** digest.js регистрирует сюда строки «находки дня», если сводка склеена с вечером. */
export function setEveningExtra(fn) { eveningHook = fn; }
async function eveningExtra() { try { return eveningHook ? await eveningHook() : []; } catch { return []; } }

// ---------- отмена ----------
async function recentDone(now) {
  const last = await kv.get('todo_last_done');
  if (!last || now - last.at > 300) return null;
  const t = await getTodo(last.id);
  return t && t.status === 'done' ? t : null;
}
export async function undoLast() {
  const last = await kv.get('todo_last_done');
  if (!last) return null;
  await db().prepare("UPDATE todos SET status = 'open', done_at = NULL WHERE id = ?").bind(last.id).run();
  await kv.delete('todo_last_done');
  await renderBoard();
  return getTodo(last.id);
}

// ---------- правка текстом ----------
const DOW_RE = [['понедельник', 'пн'], ['вторник', 'вт'], ['сред', 'ср'], ['четверг', 'чт'], ['пятниц', 'пт'], ['суббот', 'сб'], ['воскресень', 'вс']];
/** Разбор одной строки-правки. null — это не правка. Чистая функция. */
export function parseEditLine(line) {
  const l = line.trim().toLowerCase().replace(/ё/g, 'е');
  let m;
  if ((m = l.match(/^(?:удали(?:ть)?|убери|del)\s+(\d+)$/)) || (m = l.match(/^(\d+)\s+(?:удали(?:ть)?|убери)$/))) return { n: +m[1], op: 'delete' };
  if ((m = l.match(/^(\d+)\s+(?:готово|сделано|done|✅)$/))) return { n: +m[1], op: 'done' };
  if ((m = l.match(/^(\d+)\s+(?:вернуть|верни|не жду|дождался)$/))) return { n: +m[1], op: 'unwait' };
  if ((m = l.match(/^(\d+)\s+(?:⏳\s*)?жду(?:\s+(.+))?$/))) return { n: +m[1], op: 'wait', note: m[2] ? line.trim().replace(/^\d+\s+(?:⏳\s*)?жду\s+/i, '').slice(0, 60) : null };
  if ((m = l.match(/^(\d+)\s*[—–-]+\s*(.+)$/))) return { n: +m[1], op: 'rename', title: line.trim().replace(/^\d+\s*[—–-]+\s*/, '') };
  if (!(m = l.match(/^(\d+)\s+(?:на\s+|в\s+|во\s+)?(.+)$/))) return null;
  const n = +m[1], w = m[2].trim();
  if (/^сегодня$/.test(w)) return { n, op: 'move', when: 'today' };
  if (/^завтра$/.test(w)) return { n, op: 'move', when: 'tomorrow' };
  if (/^(недел[юяе]|этой неделе)$/.test(w)) return { n, op: 'move', when: 'week' };
  if (/^потом$/.test(w)) return { n, op: 'move', when: 'later' };
  const d = DOW_RE.findIndex(([long, short]) => w.startsWith(long) || w === short);
  if (d >= 0) return { n, op: 'move', when: 'dow', dow: (d + 1) % 7 };
  if ((m = w.match(/^(\d{1,2})[./](\d{1,2})$/))) return { n, op: 'move', when: 'date', d: +m[1], mo: +m[2] };
  return null;
}
/** Все строки — правки? Тогда список правок, иначе null (значит, это новые дела). */
export function parseEdits(text) {
  const lines = text.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return null;
  const out = lines.map(parseEditLine);
  return out.every(Boolean) ? out : null;
}
function resolveWhen(e, now) {
  const today = local(now);
  if (e.when === 'today') return { bucket: 'today', dueAt: null };
  if (e.when === 'week') return { bucket: 'week', dueAt: null };
  if (e.when === 'later') return { bucket: 'later', dueAt: null };
  let day;
  if (e.when === 'tomorrow') day = local(now + 86400).day;
  if (e.when === 'dow') { let k = (e.dow - today.dow + 7) % 7; if (k === 0) k = 7; day = local(now + k * 86400).day; }
  if (e.when === 'date') {
    let y = +today.day.slice(0, 4);
    const pad = (x) => String(x).padStart(2, '0');
    if (`${y}-${pad(e.mo)}-${pad(e.d)}` < today.day) y += 1;
    day = `${y}-${pad(e.mo)}-${pad(e.d)}`;
  }
  const p = parseLocal(day);
  return p ? { bucket: 'week', dueAt: p.unix, day } : null;
}
export async function applyEdits(edits) {
  const now = nowUnix();
  const order = boardOrder(await openTodos(), now);
  for (const e of edits) {
    const t = order[e.n - 1];
    if (!t) continue;
    if (e.op === 'delete') await db().prepare("UPDATE todos SET status = 'deleted', done_at = ? WHERE id = ?").bind(now, t.id).run();
    else if (e.op === 'done') { await db().prepare("UPDATE todos SET status = 'done', done_at = ? WHERE id = ?").bind(now, t.id).run(); await kv.set('todo_last_done', { id: t.id, at: now }); }
    else if (e.op === 'wait') await setWaiting(t.id, true, e.note, now);
    else if (e.op === 'unwait') await setWaiting(t.id, false, null, now);
    else if (e.op === 'rename') await db().prepare('UPDATE todos SET title = ? WHERE id = ?').bind(e.title.slice(0, 200), t.id).run();
    else if (e.op === 'move') {
      const w = resolveWhen(e, now);
      if (!w) continue;
      if (t.waitSince) await setWaiting(t.id, false, null, now);
      const remind = w.dueAt ? atLocalTime(w.dueAt, TODO_DEFAULT_REMIND) : null;
      await db().prepare('UPDATE todos SET bucket = ?, due_at = ?, due_has_time = 0, remind_at = ?, reminded = 0 WHERE id = ?')
        .bind(w.bucket, w.dueAt, remind && remind > now ? remind : null, t.id).run();
    }
  }
}

// ---------- «⏳ жду» ----------
export const waitDays = (t, now) => Math.max(0, Math.floor((now - t.waitSince) / 86400));
/** Ждёшь ответа: дело уходит в «⏳ Жду», без напоминаний по сроку. Вернуть — снова в «Сегодня». */
export async function setWaiting(id, on, note, now = nowUnix()) {
  if (on) await db().prepare('UPDATE todos SET wait_since = ?, wait_note = ?, remind_at = NULL, reminded = 0 WHERE id = ?').bind(now, note ?? null, id).run();
  else await db().prepare("UPDATE todos SET wait_since = NULL, wait_note = NULL, bucket = 'today', due_at = CASE WHEN due_at IS NOT NULL AND due_at < ? THEN NULL ELSE due_at END WHERE id = ?").bind(now, id).run();
}
/** Мягкий пинок в утреннем плане: раз в 3 дня ожидания (3, 6, 9…). Чистая функция. */
export function waitNudges(wait, now) {
  return wait.filter((t) => { const d = waitDays(t, now); return d >= 3 && d % 3 === 0; })
    .slice(0, 5)
    .map((t) => `⏳ ${waitDays(t, now)} дн. ждёшь: ${esc(t.title)}${t.waitNote ? ` (${esc(t.waitNote)})` : ''} — пнуть?`);
}

// ---------- кнопка меню бота → Mini App (один раз, в личке хозяина) ----------
export async function ensureMenuButton() {
  const owner = await kv.get('owner_id');
  if (!owner || !APP_URL) return;
  if ((await kv.get('menu_button')) === APP_URL) return;
  await api.setChatMenuButton({ chat_id: owner, menu_button: { type: 'web_app', text: 'Дела', web_app: { url: APP_URL } } });
  await kv.set('menu_button', APP_URL);
}
