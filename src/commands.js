// lib/commands.js — команды бота.

import { api, kv, tasks, InputFile } from './sdk.js';
import { KEY_NAME } from './claude.js';
import { GEMINI_KEY_NAME } from './gemini.js';
import * as store from './store.js';
import { sendDigest } from './digest.js';
import { esc, localDate } from './util.js';
import { icon, noteName, noteMarkdown } from './view.js';
import { makeZip } from './zip.js';
import { cleanSource } from './analyze.js';
import { sweep, sendBoardTo, addDirect, undoLast } from './todo.js';

const HELP = `<b>INBOX-бот</b>
Пересылай сюда всё интересное: посты, ссылки, скрины, мысли. Я сохраню находку, разберу её с Claude и отвечу: тип, следующий шаг, как это использовать тебе и черновик поста, если он напрашивается.

Вечером в 19:00 в одном сообщении: что осталось из дел и находки за день.

<b>Дела</b>
Добавь меня админом в форум (QAPSHYQ) (права: удалять и закреплять сообщения), открой тему «✅ Дела» и напиши там /tasks.
Дальше просто пиши туда дела: каждое сразу попадает в закреплённый список, сообщение я удаляю.
Правка там же: «1 сегодня», «2 завтра», «3 на пятницу», «4 на 15.12», «удали 3», «2 — новый текст», «2 готово». /undo — вернуть последнее закрытое.
Напоминания приходят сюда, в личку; в 10:00 — план на день, в 19:00 — итог дня.
/todo — список дел
/add текст — добавить дело отсюда
/sweep — добрать из темы то, что не разобралось
/undo — вернуть последнее закрытое дело

/list — последние 10 находок
/drafts — находки с черновиками постов
/digest — сводка за сегодня прямо сейчас
/export — новые заметки .md одним архивом (для папки 00_INBOX); /export all — все
/makedrafts — сделать черновики из всех находок и отправить в группу
/cleaninbox — убрать из лички находки, чьи черновики уже в группе
/usage — сколько токенов ушло за неделю
/retry — заново разобрать то, что не получилось
/bind — подключить канал черновиков (в теме форума — эту тему)
/gkey AIza… — сохранить ключ Gemini (бесплатный, aistudio.google.com)
/key sk-ant-… — ключ Claude API, если когда-нибудь переключишься на Claude
Сообщение с ключом я сразу удаляю.

Ничего никуда не публикую сам: черновики сами уходят только в твою закрытую группу черновиков.`;

export async function runCommand(message, cmd, args) {
  const chatId = message.chat.id;
  const send = (text, extra = {}) => api.sendMessage({ chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });

  switch (cmd) {
    case 'start':
    case 'help':
      await send(HELP);
      return true;

    case 'key': {
      await api.deleteMessage({ chat_id: chatId, message_id: message.message_id }).catch(() => {});
      const key = args.trim();
      if (!key.startsWith('sk-ant-')) {
        await send('Ключ должен начинаться с <code>sk-ant-</code>. Пришли так: <code>/key sk-ant-…</code>');
        return true;
      }
      await kv.set(KEY_NAME, key);
      await send('🔑 Ключ сохранил, сообщение с ним удалил. Пришли любую находку для проверки.');
      return true;
    }

    case 'gkey': {
      await api.deleteMessage({ chat_id: chatId, message_id: message.message_id }).catch(() => {});
      const key = args.trim();
      if (key.length < 20) {
        await send('Пришли так: <code>/gkey AIza…</code> (ключ из aistudio.google.com → Get API key)');
        return true;
      }
      await kv.set(GEMINI_KEY_NAME, key);
      await kv.delete('gemini_model');
      await send('🔑 Ключ Gemini сохранил, сообщение с ним удалил. Пришли любую находку для проверки.');
      return true;
    }

    case 'todo':
      await sendBoardTo(chatId);
      return true;

    case 'add': {
      if (!args.trim()) { await send('Пример: <code>/add оплатить хостинг до пятницы</code>'); return true; }
      const items = await addDirect(args.trim());
      await send(`✅ Добавил: ${items.map((t) => esc(t.title)).join('; ')}`);
      return true;
    }

    case 'undo': {
      const t = await undoLast();
      await send(t ? `↩️ Вернул в список: ${esc(t.title)}` : 'Нечего возвращать.');
      return true;
    }
    case 'sweep': {
      const r = await sweep();
      await send(r.added ? `🧹 Забрал в список: ${r.added}. /todo — посмотреть.` : 'В теме «Дела» новых дел нет.');
      return true;
    }

    case 'digest':
      await sendDigest(chatId);
      return true;

    case 'list': {
      const items = await store.lastFinds(10);
      if (!items.length) { await send('Пока пусто.'); return true; }
      await send(items.map((f) => `${icon(f.type)} #${f.id} ${esc(f.title || (f.text ?? '').slice(0, 40))} · ${esc(f.type ?? f.status)}`).join('\n'));
      return true;
    }

    case 'drafts': {
      const items = (await store.lastFinds(50)).filter((f) => f.draft).slice(0, 10);
      if (!items.length) { await send('Черновиков пока нет.'); return true; }
      await send(items.map((f) => `${f.sentToDrafts ? '✓' : '✍️'} #${f.id} ${esc(f.title)}`).join('\n')
        + '\n\nЧтобы открыть черновик, нажми «Черновик» под разбором находки.');
      return true;
    }

    case 'makedrafts': {
      if (!(await kv.get('drafts_chat_id'))) { await send('Сначала подключи группу черновиков: добавь меня в группу и напиши там /bind.'); return true; }
      const items = (await store.lastFinds(20)).filter((f) => !f.sentToDrafts);
      if (!items.length) { await send('Все находки уже в черновиках.'); return true; }
      await send(`✍️ Делаю черновики для ${items.length} находок…`);
      await tasks.enqueue('makedrafts', { ids: items.map((f) => f.id), chatId });
      return true;
    }
    case 'cleaninbox': {
      const items = (await store.lastFinds(200)).filter((f) => f.sentToDrafts);
      let n = 0;
      for (const f of items) if (await cleanSource(f)) n++;
      await send(`🧹 Убрал из INBOX ${n} исходных сообщений (их черновики уже в группе).`);
      return true;
    }
    case 'usage': {
      const lines = [];
      for (let i = 0; i < 7; i++) {
        const day = new Date(Date.now() + 5 * 3600e3 - i * 86400e3).toISOString().slice(0, 10);
        const u = await kv.get(`usage:${day}`);
        if (u) lines.push(`${day}: ${u.calls} разб., ${u.total.toLocaleString('ru')} токенов (вход ${u.in.toLocaleString('ru')}, выход ${u.out.toLocaleString('ru')})`);
      }
      const model = (await kv.get('gemini_model')) ?? 'gemini-flash-lite-latest';
      await send((lines.length ? lines.join('\n') : 'Пока ни одного разбора.') + `\n\nМодель: ${model}. Бесплатный лимит Gemini считается в запросах в день, а не в деньгах; точный остаток видно в aistudio.google.com → Usage.`);
      return true;
    }
    case 'retry': {
      const items = await store.failedFinds(10);
      if (!items.length) { await send('Всё разобрано, повторять нечего.'); return true; }
      for (const f of items) {
        await store.updateFind(f.id, { status: 'new', error: null });
        await tasks.enqueue('analyze', { id: f.id });
      }
      await send(`🔁 Разбираю заново: ${items.length}.`);
      return true;
    }

    case 'export': {
      const all = args.trim() === 'all';
      const lastId = all ? 0 : Number(await kv.get('last_export_id') ?? 0);
      const items = (await store.findsAfterId(lastId)).filter((f) => f.status === 'done');
      if (!items.length) { await send('Новых разобранных заметок нет. Все: /export all'); return true; }
      const names = new Set();
      const files = items.map((f) => {
        let name = noteName(f);
        if (names.has(name)) name = name.replace(/\.md$/, `-${f.id}.md`);
        names.add(name);
        return { name, text: noteMarkdown(f) };
      });
      const { day } = localDate(Math.floor(Date.now() / 1000));
      await api.sendDocument({
        chat_id: chatId,
        document: new InputFile(makeZip(files), `inbox-${day}.zip`, { type: 'application/zip' }),
        caption: `${files.length} заметок. Распакуй в ~/_AI/00_INBOX.`,
      });
      await kv.set('last_export_id', items[items.length - 1].id);
      return true;
    }

    case 'bind': {
      const code = `inbox-${Math.random().toString(36).slice(2, 8)}`;
      await kv.set('bind_code', code, { ttl: 900 });
      await send(`<b>Группа:</b> добавь меня в группу и напиши там /bind.\n\n<b>Или канал:</b>\n1. Создай закрытый канал (например «Черновики»).\n2. Добавь меня туда администратором с правом публиковать.\n3. Опубликуй в канале сообщение:\n<code>${code}</code>\n\nКод действует 15 минут. Сообщение с кодом я потом удалю.`);
      return true;
    }

    case 'unbind':
      await kv.delete('drafts_chat_id');
      await kv.delete('drafts_thread_id');
      await send('Канал черновиков отключён.');
      return true;

    default:
      return false;
  }
}
