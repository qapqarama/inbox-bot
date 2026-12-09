// lib/config.js — все настройки Inbox-бота. Меняй только этот файл.

// Часовой пояс (Алматы = +5). Нужен для дат в сводке и в экспорте.
export const TZ_OFFSET_HOURS = 5;

// Чем разбирать находки:
//   'gemini' — бесплатный уровень Gemini API (ключ из aistudio.google.com), по умолчанию;
//   'claude' — Claude API (платно, ключ с platform.claude.com), разбор глубже.
export const PROVIDER = 'gemini';

// Модель Gemini. Если такой нет, бот сам найдёт доступную Flash-модель и запомнит её.
export const GEMINI_MODEL = 'gemini-flash-lite-latest'; // быстрая: укладывается в 30 с лимит Cloudflare

// Для PROVIDER = 'claude': модель и глубина размышлений (low = быстро и дёшево).
export const MODEL = 'claude-opus-5-5';
export const EFFORT = 'low';

// Кто ты — это попадает в каждый разбор, чтобы советы были про тебя.
// Перепиши своими словами, когда захочешь.
export const ABOUT_ME = `
Меня зовут Мади, я из Алматы. Работаю с видео: монтаж, цветокоррекция в DaVinci Resolve,
съёмочные материалы, AI-инструменты для видео и картинок (Acme, Gemini, Claude и т.п.).
Веду (пока тихо) свой Telegram-канал: хочу без шума собрать первую аудиторию,
писать про AI-инструменты, цветокоррекцию и то, как я сам ими пользуюсь.
Пишу по-русски, просто и по-человечески, без инфоцыганства и громких обещаний.
`.trim();

// Типы находок.
export const TYPES = ['тест', 'учёба', 'контент', 'обсудить', 'обдумать'];

// Сколько символов страницы по ссылке отдавать Claude.
export const PAGE_CHARS = 12000;

// Показывать ли модели картинки/скрины. false: только текст и подпись («зачем закинул»).
export const READ_IMAGES = true;

// Запасной бесплатный «мозг»: Cloudflare Workers AI (если Gemini упёрся в лимит или молчит).
// Картинки он не читает, только текст.
export const FALLBACK_WORKERS_AI = true;
export const WORKERS_AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

// ДЕЛА. Когда бот забирает дела из темы «Дела» (время Алматы, кратно 5 минутам).
// Первое время — утро (присылает план на день), последнее — вечер (что осталось).
export const TODO_SWEEP_TIMES = ['10:00', '19:00'];
// Во сколько напоминать, если у дела есть только дата без времени.
export const TODO_DEFAULT_REMIND = '10:00';
// Время ежедневной сводки INBOX. Если совпадает с последним TODO_SWEEP_TIMES (19:00),
// находки дня приходят в одном вечернем сообщении вместе с делами.
export const DIGEST_TIME = '19:00';

// Голосовые: Whisper в Workers AI — запасной, если Gemini не расшифровал.
export const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
// Больше — не расшифровываем (CPU бесплатного Workers). ~3 минуты голосового.
export const VOICE_MAX_BYTES = 700_000;

// Mini App «Дела»: адрес воркера и прямая ссылка t.me (её даёт BotFather /newapp).
export const APP_URL = 'https://inbox-bot.inbox-desk.workers.dev/app';
export const APP_LINK = 'https://t.me/qapinbox_bot/dela';
