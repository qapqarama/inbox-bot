// src/handlers.js — сообщения, кнопки и посты канала.

import { api, kv, cache, tasks } from './sdk.js';
import { runCommand } from './commands.js';
import * as store from './store.js';
import { firstLink, forwardSource, esc } from './util.js';
import { findCard, findKeyboard, draftPost } from './view.js';
import { getTopic, topicOf, bindTopic, captureTodo, sweep, onTodoCallback, addFromFind } from './todo.js';

function kindOf(m) {
  if (m.photo) return 'photo';
  if (m.voice || m.audio || m.video_note) return 'voice';
  if (m.video || m.animation) return 'video';
  if (m.document) return 'document';
  if (m.text) return 'text';
  return 'other';
}

function fileIdOf(m) {
  if (m.photo) {
    // Берём размер поменьше (до ~800 px): быстрее и дешевле для разбора.
    const ok = m.photo.filter((p) => p.width <= 900);
    return (ok.length ? ok[ok.length - 1] : m.photo[0]).file_id;
  }
  return m.video?.file_id ?? m.animation?.file_id ?? m.document?.file_id ?? m.voice?.file_id ?? m.audio?.file_id ?? m.video_note?.file_id ?? null;
}

/** Группа черновиков: хозяин пишет /bind прямо в группе (или код из /bind). */
async function onGroupMessage(message) {
  const chatId = message.chat.id;
  // Группа стала супергруппой: у неё новый id.
  if (message.migrate_to_chat_id) {
    if (String(await kv.get('drafts_chat_id')) === String(chatId)) await kv.set('drafts_chat_id', message.migrate_to_chat_id);
    return;
  }
  const owner = await kv.get('owner_id');
  if (!owner || message.from?.id !== owner) return;
  const text = (message.text ?? '').trim();

  // ДЕЛА: /tasks в теме делает её темой «Дела», /sweep — забрать дела сейчас.
  if (/^\/tasks(@\w+)?$/i.test(text)) return bindTopic(message);
  const topic = await getTopic();
  const inTodo = topic && topic.chatId === chatId && topic.threadId === topicOf(message);
  if (inTodo && /^\/sweep(@\w+)?$/i.test(text)) {
    await api.deleteMessage({ chat_id: chatId, message_id: message.message_id }).catch(() => {});
    await sweep();
    return;
  }
  if (inTodo && !text.startsWith('/')) return captureTodo(message);

  const code = await kv.get('bind_code');
  if (!/^\/bind(@\w+)?(\s+\S+)?$/i.test(text) && !(code && text === code)) return;
  await kv.set('drafts_chat_id', chatId);
  const thread = topicOf(message);
  if (thread) await kv.set('drafts_thread_id', thread); else await kv.delete('drafts_thread_id');
  await kv.delete('bind_code');
  await api.deleteMessage({ chat_id: chatId, message_id: message.message_id }).catch(() => {});
  await api.sendMessage({ chat_id: chatId, ...(thread ? { message_thread_id: thread } : {}), text: `✅ ${thread ? 'Эта тема' : 'Эта группа'} подключена для черновиков. Кнопка «В черновики» под разбором будет присылать посты сюда.` });
}

export async function onMessage(message) {
  if (message.chat.type === 'group' || message.chat.type === 'supergroup') return onGroupMessage(message);
  if (message.chat.type !== 'private') return;
  const userId = message.from?.id;
  let owner = await kv.get('owner_id');

  // Первый, кто напишет /start, становится хозяином бота.
  if (!owner) {
    if (message.text?.startsWith('/start')) {
      await kv.set('owner_id', userId);
      owner = userId;
      await api.sendMessage({ chat_id: message.chat.id, text: '👋 Готово, теперь бот только твой.\nСледующий шаг: пришли ключ Gemini командой <code>/gkey AIza…</code> (бесплатный, aistudio.google.com).\nСписок команд: /help', parse_mode: 'HTML' });
    } else {
      await api.sendMessage({ chat_id: message.chat.id, text: 'Напиши /start, чтобы привязать бота к себе.' });
    }
    return;
  }
  if (userId !== owner) return;

  const text = message.text ?? message.caption ?? '';
  const cmd = message.text?.match(/^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  if (cmd) {
    const known = await runCommand(message, cmd[1].toLowerCase(), cmd[2] ?? '');
    if (!known) await api.sendMessage({ chat_id: message.chat.id, text: 'Не знаю такую команду. Список: /help' });
    return;
  }

  // Похоже на ключ/токен: не сохраняем, удаляем сообщение.
  const t = (message.text ?? '').trim();
  if (message.text && (/^(AIza|AQ\.|sk-ant-)/.test(t) || /^[A-Za-z0-9_\-.:]{30,}$/.test(t))) {
    await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }).catch(() => {});
    await api.sendMessage({ chat_id: message.chat.id, text: 'Это похоже на ключ или токен, я его не сохранил и удалил сообщение. Ключ Gemini отправляй так: /gkey …' });
    return;
  }

  // Альбом приходит пачкой сообщений: разбираем только первое.
  if (message.media_group_id && !(await cache.add(`mg:${message.media_group_id}`, 1, { ttl: 600 }))) return;

  const find = await store.saveFind({
    kind: kindOf(message),
    text,
    link: firstLink(message),
    fileId: fileIdOf(message),
    source: forwardSource(message),
    chatId: message.chat.id,
    messageId: message.message_id,
    createdAt: message.date,
  });

  const reply = await api.sendMessage({
    chat_id: message.chat.id,
    text: '📥 Принял, разбираю…',
    reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
  });
  await store.updateFind(find.id, { replyId: reply.message_id });
  await tasks.enqueue('analyze', { id: find.id });
}

export async function onCallback(query) {
  const answer = (text = '') => api.answerCallbackQuery({ callback_query_id: query.id, text });
  const owner = await kv.get('owner_id');
  if (!owner || query.from.id !== owner) return answer('Это не твой INBOX.');

  if (String(query.data ?? '').startsWith('t:')) return onTodoCallback(query, answer);
  const [action, rawId] = String(query.data ?? '').split(':');
  const f = await store.getFind(Number(rawId));
  if (!f) return answer('Находка уже удалена.');
  const msg = query.message;

  if (action === 'v') {
    await answer();
    await api.sendMessage({ chat_id: f.chatId, text: draftPost(f), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    return;
  }

  if (action === 'f') {
    if (f.todoId) return answer('Уже в делах.');
    const todoId = await addFromFind(f);
    await store.updateFind(f.id, { todoId });
    await answer('→ Добавил в «Дела» (на неделе).');
  } else if (action === 'd') {
    const channel = await kv.get('drafts_chat_id');
    if (!channel) return answer('Сначала подключи канал черновиков: /bind');
    if (f.sentToDrafts) return answer('Уже в черновиках.');
    const thread = await kv.get('drafts_thread_id');
    await api.sendMessage({ chat_id: channel, ...(thread ? { message_thread_id: thread } : {}), text: draftPost(f), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    await store.updateFind(f.id, { sentToDrafts: 1 });
    await answer('Отправил в канал черновиков.');
  } else if (action === 'r') {
    await store.updateFind(f.id, { status: 'new', error: null });
    await tasks.enqueue('analyze', { id: f.id });
    await answer('Разбираю заново…');
  } else if (action === 'x') {
    await store.deleteFind(f.id);
    await answer('Удалил.');
    if (msg) await api.editMessageText({ chat_id: msg.chat.id, message_id: msg.message_id, text: `🗑 Удалено: ${esc(f.title ?? 'находка')}`, parse_mode: 'HTML' }).catch(() => {});
    return;
  } else {
    return answer();
  }

  const updated = await store.getFind(f.id);
  if (msg) {
    await api.editMessageText({
      chat_id: msg.chat.id, message_id: msg.message_id,
      text: findCard(updated), parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: findKeyboard(updated),
    }).catch(() => {});
  }
}

/** Подключение канала черновиков по коду из /bind. */
export async function onChannelPost(post) {
  const code = await kv.get('bind_code');
  if (!code || (post.text ?? '').trim() !== code) return;
  await kv.set('drafts_chat_id', post.chat.id);
  await kv.delete('drafts_thread_id');
  await kv.delete('bind_code');
  await api.deleteMessage({ chat_id: post.chat.id, message_id: post.message_id }).catch(() => {});
  const owner = await kv.get('owner_id');
  if (owner) await api.sendMessage({ chat_id: owner, text: `✅ Канал «${post.chat.title}» подключён. Кнопка «В черновики» теперь отправляет посты туда.` });
}
