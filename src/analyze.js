// tasks/analyze.js — разбор одной находки в фоне (сразу после того, как ты её прислал).

import { api, fetch, kv } from './sdk.js';
import { PAGE_CHARS, READ_IMAGES } from './config.js';
import { analyzeFind } from './ai.js';
import * as store from './store.js';
import { htmlToText, toBase64, imageMime } from './util.js';
import { findCard, findKeyboard, draftPost } from './view.js';
import { transcribe } from './voice.js';

const decode = (s) => String(s ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const meta = (html, name) => decode(html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)`, 'i'))?.[1]
  ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i'))?.[1]);

/** YouTube: oEmbed (название + канал) — без тяжёлой страницы. Threads: OpenGraph-теги (тело страницы — пустая JS-оболочка). */
export async function readSpecial(url) {
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\.|^m\./, ''); } catch { return null; }
  try {
    if (/^(youtube\.com|youtu\.be|music\.youtube\.com)$/.test(host)) {
      const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
      if (!res.ok) return null;
      const j = await res.json();
      return [`YouTube-видео`, j.title && `Название: ${j.title}`, j.author_name && `Канал: ${j.author_name}`].filter(Boolean).join('\n');
    }
    if (/^threads\.(net|com)$/.test(host)) {
      const res = await fetch(url, { headers: { 'user-agent': 'facebookexternalhit/1.1' } });
      if (!res.ok) return null;
      const html = await res.text();
      const t = meta(html, 'og:title'), d = meta(html, 'og:description');
      return t || d ? [`Пост в Threads`, t && `Автор/заголовок: ${t}`, d && `Текст: ${d}`].filter(Boolean).join('\n') : null;
    }
  } catch { return null; }
  return null;
}

async function readPage(url) {
  const special = await readSpecial(url);
  if (special) return special;
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (InboxBot)' } });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('html') && !type.includes('text')) return null;
    const text = htmlToText(await res.text());
    return text ? text.slice(0, PAGE_CHARS) : null;
  } catch {
    return null;
  }
}

async function readImage(find) {
  if (find.kind !== 'photo' || !find.fileId) return null;
  try {
    const bytes = await api.getFileContent(find.fileId);
    if (bytes.length > 400_000) return null; // base64 больших файлов не влезает в 10 мс CPU бесплатного Workers
    return { data: toBase64(bytes), mime: imageMime(bytes) };
  } catch {
    return null;
  }
}

/** INBOX чистый: черновик в группе — исходное сообщение находки в личке больше не нужно.
 *  Разбор бота (с кнопкой «→ В дела») остаётся. Telegram не даст удалить старше 48 ч — тогда молча пропускаем. */
export async function cleanSource(f) {
  if (!f?.chatId || !f?.messageId || f.chatId < 0) return false;
  return api.deleteMessage({ chat_id: f.chatId, message_id: f.messageId }).then(() => true, () => false);
}

/** Черновик → в группу/канал черновиков (один раз). true, если отправлен. */
export async function sendDraft(f) {
  if (!f?.draft || f.sentToDrafts) return false;
  const target = await kv.get('drafts_chat_id');
  if (!target) return false;
  try {
    const thread = await kv.get('drafts_thread_id');
    await api.sendMessage({ chat_id: target, ...(thread ? { message_thread_id: thread } : {}), text: draftPost(f), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    await store.updateFind(f.id, { sentToDrafts: 1 });
    await cleanSource(f);
    return true;
  } catch (e) { console.error('drafts send failed', e?.description ?? e?.message); return false; }
}

export default async function (input, ctx) {
  const find = await store.getFind(Number(input.id));
  if (!find) return;
  if (input.forceDraft && find.draft) return sendDraft(find);

  // Голосовое без текста: сначала расшифровка, она и становится текстом находки.
  if (find.kind === 'voice' && find.fileId && !(find.text ?? '').trim()) {
    const v = await transcribe({ fileId: find.fileId, mime: '' });
    if (v.ok) { await store.updateFind(find.id, { text: `🎙 ${v.text}` }); find.text = `🎙 ${v.text}`; }
    else {
      await store.updateFind(find.id, { status: 'error', error: `🎙 ${v.error}` });
      const failed = await store.getFind(find.id);
      const payload = { text: findCard(failed), parse_mode: 'HTML', reply_markup: findKeyboard(failed) };
      if (failed.replyId) await api.editMessageText({ chat_id: failed.chatId, message_id: failed.replyId, ...payload }).catch(() => {});
      return;
    }
  }

  // Картинки/скрины модели не показываем: смысл берём из подписи Мади («зачем закинул»).
  const page = find.link ? await readPage(find.link) : null;
  const image = READ_IMAGES ? await readImage(find) : null;

  const r = await analyzeFind(find, page, image, { forceDraft: !!input.forceDraft });
  if (r.ok) {
    const x = r.result;
    await store.updateFind(find.id, {
      status: 'done',
      error: null,
      type: x.type,
      title: x.title,
      slug: x.slug,
      tags: (x.tags ?? []).map((t) => '#' + String(t).replace(/^#/, '').replace(/\s+/g, '_')).join(' '),
      summary: x.summary,
      nextStep: x.next_step,
      useForMe: x.use_for_me,
      draft: x.post_draft?.trim() || null,
      imageIdea: x.image_idea?.trim() || null,
    });
  } else {
    await store.updateFind(find.id, { status: 'error', error: r.error });
  }

  await sendDraft(await store.getFind(find.id));
  const updated = await store.getFind(find.id);
  const payload = {
    text: findCard(updated),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: findKeyboard(updated),
  };
  if (updated.replyId) {
    try {
      await api.editMessageText({ chat_id: updated.chatId, message_id: updated.replyId, ...payload });
      return;
    } catch (e) {
      if (String(e.description ?? '').includes('not modified')) return;
    }
  }
  const sent = await api.sendMessage({ chat_id: updated.chatId, ...payload });
  await store.updateFind(find.id, { replyId: sent.message_id });
}
