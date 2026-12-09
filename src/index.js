// src/index.js — точка входа Cloudflare Worker.
//   POST /tg     — сюда Telegram присылает обновления (webhook)
//   GET  /setup  — один раз: говорит Telegram, куда слать обновления
//   cron         — каждые 5 минут: дела, напоминания, сводка (время в config.js)

import { init, registerTasks, api } from './sdk.js';
import analyze from './analyze.js';
import * as store from './store.js';
import { sendDigest } from './digest.js';
import { onMessage, onCallback, onChannelPost } from './handlers.js';
import { handleApp } from './webapp.js';
import { todoTick, setEveningExtra } from './todo.js';
import { DIGEST_TIME, TODO_SWEEP_TIMES } from './config.js';
import { digestBlock } from './digest.js';

// Сводка склеена с вечерним итогом дел — одно сообщение вместо двух.
const DIGEST_IN_EVENING = DIGEST_TIME === TODO_SWEEP_TIMES.at(-1);
if (DIGEST_IN_EVENING) setEveningExtra(digestBlock);
import { localDate } from './util.js';

registerTasks({
  analyze,
  digest: () => sendDigest(),
  // Все находки разом (параллельно: у фоновой работы ~30 с на всё).
  async makedrafts({ ids, chatId }) {
    await Promise.allSettled(ids.map((id) => analyze({ id, forceDraft: true })));
    const sent = (await Promise.all(ids.map((id) => store.getFind(id)))).filter((f) => f?.sentToDrafts).length;
    await api.sendMessage({ chat_id: chatId, text: `✅ Готово: в группе черновиков ${sent} из ${ids.length}.` + (sent < ids.length ? ' Остальные не получились, повтори /makedrafts.' : '') });
  },
});

async function handleUpdate(u) {
  if (u.message) return onMessage(u.message);
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.channel_post) return onChannelPost(u.channel_post);
}

export default {
  async fetch(request, env, ctx) {
    init(env, ctx);
    const url = new URL(request.url);

    if (url.pathname === '/setup') {
      if (!env.WEBHOOK_SECRET || url.searchParams.get('k') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      await api.setWebhook({
        url: `${url.origin}/tg`,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query', 'channel_post'],
        drop_pending_updates: false,
      });
      const info = await api.getWebhookInfo();
      return new Response(JSON.stringify({ ok: true, url: info.url, pending: info.pending_update_count, last_error: info.last_error_message ?? null }, null, 2));
    }

    if (url.pathname === '/tg' && request.method === 'POST') {
      if (request.headers.get('x-telegram-bot-api-secret-token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const update = await request.json();
      // Сразу отвечаем Telegram 200, а работу делаем в фоне (до 30 секунд).
      ctx.waitUntil(handleUpdate(update).catch((e) => console.error('update failed:', e?.message)));
      return new Response('ok');
    }

    const app = await handleApp(request, env);
    if (app) return app;

    return new Response('INBOX bot is running');
  },

  async scheduled(event, env, ctx) {
    init(env, ctx);
    const { time } = localDate(Math.floor(event.scheduledTime / 1000));
    if (!DIGEST_IN_EVENING && time === DIGEST_TIME) ctx.waitUntil(sendDigest().catch((e) => console.error('digest failed:', e?.message)));
    ctx.waitUntil(todoTick(event.scheduledTime).catch((e) => console.error('todo tick failed:', e?.message)));
  },
};
