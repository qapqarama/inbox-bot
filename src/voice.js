// src/voice.js — голосовые, аудио и «кружки» → текст.
// Основной путь: Gemini (аудио прямо в запросе, бесплатный уровень). Запасной: Cloudflare Workers AI (Whisper).

import { api, getAI } from './sdk.js';
import { geminiJSON } from './gemini.js';
import { toBase64 } from './util.js';
import { WHISPER_MODEL, VOICE_MAX_BYTES } from './config.js';

/** Голос/аудио/кружок в сообщении → { fileId, kind } или null. */
export function mediaOf(m) {
  if (m.voice) return { fileId: m.voice.file_id, kind: 'voice', mime: m.voice.mime_type };
  if (m.video_note) return { fileId: m.video_note.file_id, kind: 'video_note', mime: 'video/mp4' };
  if (m.audio) return { fileId: m.audio.file_id, kind: 'audio', mime: m.audio.mime_type };
  return null;
}

/** MIME по первым байтам (Telegram не всегда его даёт). Чистая функция. */
export function sniffMime(bytes, hint = '') {
  const s = (a, b) => String.fromCharCode(...bytes.subarray(a, b));
  if (s(0, 4) === 'OggS') return 'audio/ogg';
  if (s(4, 8) === 'ftyp') return hint.startsWith('video') ? 'video/mp4' : 'audio/mp4';
  if (s(0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (s(0, 4) === 'RIFF') return 'audio/wav';
  return hint || 'audio/ogg';
}

const SYSTEM = 'Ты расшифровываешь голосовые сообщения Мади (русский, иногда казахский и английские слова). Пиши дословно, с пунктуацией, без пояснений. Если речи нет — пустая строка.';

/** → { ok: true, text } или { ok: false, error } */
export async function transcribe(media) {
  let bytes;
  try { bytes = await api.getFileContent(media.fileId); } catch (e) { return { ok: false, error: `Не смог скачать файл из Telegram: ${e?.description ?? e?.message}` }; }
  if (bytes.length > VOICE_MAX_BYTES) return { ok: false, error: 'Слишком длинная запись для бесплатного разбора. Скажи короче (до ~3 минут голосом) или напиши текстом.' };
  const mime = sniffMime(bytes, media.mime);
  const data = toBase64(bytes);

  const g = await geminiJSON(SYSTEM, 'Расшифруй запись. Ответ JSON: {"text": string}', { image: { mime, data }, timeoutMs: 15000 });
  const gText = g.ok ? String(g.json?.text ?? '').trim() : '';
  if (gText) return { ok: true, text: gText, via: 'gemini' };

  const ai = getAI();
  if (ai && mime !== 'video/mp4') {
    try {
      const r = await ai.run(WHISPER_MODEL, { audio: data, language: 'ru' });
      const text = String(r?.text ?? '').trim();
      if (text) return { ok: true, text, via: 'whisper' };
    } catch (e) { console.error('whisper', e?.message); }
  }
  if (g.ok) return { ok: false, error: 'Не расслышал речь в записи.' };
  return { ok: false, error: `Не смог расшифровать: ${g.error}` };
}
