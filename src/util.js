// lib/util.js — мелкие помощники.

import { TZ_OFFSET_HOURS } from './config.js';

export function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Первая ссылка из текста и entities сообщения. */
export function firstLink(message) {
  const ents = [...(message.entities ?? []), ...(message.caption_entities ?? [])];
  const src = message.text ?? message.caption ?? '';
  for (const e of ents) {
    if (e.type === 'text_link' && e.url) return e.url;
    if (e.type === 'url') return src.slice(e.offset, e.offset + e.length);
  }
  const m = src.match(/https?:\/\/\S+/);
  return m ? m[0] : null;
}

/** Откуда переслано. */
export function forwardSource(message) {
  const o = message.forward_origin;
  if (!o) return null;
  if (o.type === 'channel') return o.chat?.title + (o.chat?.username ? ` (@${o.chat.username})` : '');
  if (o.type === 'user') return [o.sender_user?.first_name, o.sender_user?.last_name].filter(Boolean).join(' ');
  if (o.type === 'hidden_user') return o.sender_user_name;
  if (o.type === 'chat') return o.sender_chat?.title;
  return null;
}

/** Дата по твоему часовому поясу: YYYY-MM-DD и HH:MM. */
export function localDate(unix) {
  const d = new Date((unix + TZ_OFFSET_HOURS * 3600) * 1000);
  const iso = d.toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** Начало сегодняшнего дня (по твоему поясу) в unix-секундах. */
export function startOfLocalDay(nowUnix) {
  const shift = TZ_OFFSET_HOURS * 3600;
  return Math.floor((nowUnix + shift) / 86400) * 86400 - shift;
}

/** Грубо превращает HTML страницы в текст. */
export function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
  const desc = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']*)/i)?.[1] ?? '';
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return [title && `Заголовок: ${title}`, desc && `Описание: ${desc}`, body].filter(Boolean).join('\n');
}

export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(bin);
}

export function imageMime(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif';
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return 'image/webp';
  return 'image/jpeg';
}
