// Этап 2: голосовые в «Дела» и в INBOX.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { makeD1 } from './d1mock.mjs';
const P = process.argv[2] ?? process.cwd();
const DB = makeD1(fs.readFileSync(P + '/schema.sql', 'utf8'));
const calls = [];
let mid = 1000;
let gemini = [];            // очередь ответов Gemini: объект JSON или {status}
let fileBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]); // OggS…
let whisper = { text: '' }; let whisperCalls = 0;
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('api.telegram.org/file/')) return new Response(fileBytes);
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    const body = JSON.parse(init.body);
    calls.push({ method, body });
    const res = method === 'sendMessage' ? { message_id: ++mid } : method === 'getFile' ? { file_path: 'voice/a.oga' } : true;
    return new Response(JSON.stringify({ ok: true, result: res }));
  }
  if (url.includes('generativelanguage')) {
    const body = JSON.parse(init.body);
    const r = gemini.shift();
    calls.push({ method: 'GEMINI', parts: body.contents[0].parts });
    if (r?.status) return new Response(JSON.stringify({ error: { message: 'quota' } }), { status: r.status });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }], usageMetadata: {} }));
  }
  throw new Error('unexpected fetch ' + url);
};
const env = { DB, BOT_TOKEN: 'x', WEBHOOK_SECRET: 's', AI: { run: async (model, inp) => {
  if (model.includes('whisper')) { whisperCalls++; assert.equal(typeof inp.audio, 'string'); return whisper; }
  return { response: '{}' };
} } };
const waits = []; const ctx = { waitUntil: (p) => waits.push(p) };
const flush = async () => { while (waits.length) await waits.shift(); };
const worker = (await import(P + '/src/index.js')).default;
const voice = await import(P + '/src/voice.js');
const post = async (u) => { await worker.fetch(new Request('https://x/tg', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 's' }, body: JSON.stringify(u) }), env, ctx); await flush(); };
const OWNER = 42, GROUP = -100777, THREAD = 5;
const now = Math.floor(Date.now() / 1000);
await post({ message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/start', date: now } });
await DB.prepare("INSERT INTO settings (key,value) VALUES ('gemini_api_key', '\"AIzaTEST\"')").run();
await post({ message: { message_id: 2, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, text: '/tasks', is_topic_message: true, message_thread_id: THREAD, date: now } });

// pure
assert.equal(voice.sniffMime(new Uint8Array([0x4f, 0x67, 0x67, 0x53])), 'audio/ogg');
assert.equal(voice.sniffMime(new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]), 'video/mp4'), 'video/mp4');
assert.equal(voice.sniffMime(new Uint8Array([0x49, 0x44, 0x33, 0])), 'audio/mpeg');
assert.deepEqual(voice.mediaOf({ video_note: { file_id: 'v' } }), { fileId: 'v', kind: 'video_note', mime: 'video/mp4' });

const voiceInTopic = (id, extra = {}) => post({ message: { message_id: id, chat: { id: GROUP, type: 'supergroup' }, from: { id: OWNER }, voice: { file_id: 'F' + id, duration: 4, mime_type: 'audio/ogg' }, is_topic_message: true, message_thread_id: THREAD, date: now, ...extra } });

// 1) voice → Gemini transcript → parsed as todo, message deleted
gemini = [{ text: 'Напомни завтра скинуть драфт Арману' }, { tasks: [{ from: 1, title: 'Скинуть драфт #арман', due: '', remind: '', bucket: 'week' }] }];
calls.length = 0;
await voiceInTopic(10);
const g1 = calls.filter((c) => c.method === 'GEMINI');
assert.equal(g1.length, 2);
assert.equal(g1[0].parts[0].inline_data.mime_type, 'audio/ogg');
assert.ok(calls.find((c) => c.method === 'deleteMessages' && c.body.message_ids.includes(10)), 'voice deleted after parse');
assert.ok((await DB.prepare("SELECT * FROM todos WHERE title='Скинуть драфт #арман'").first()), 'todo saved');
assert.equal(whisperCalls, 0);

// 2) Gemini quota → Whisper fallback
gemini = [{ status: 429 }, { tasks: [{ from: 1, title: 'Купить карту памяти', due: '', remind: '', bucket: 'later' }] }];
whisper = { text: 'купить карту памяти' };
calls.length = 0;
await voiceInTopic(11);
assert.equal(whisperCalls, 1);
assert.ok((await DB.prepare("SELECT * FROM todos WHERE title='Купить карту памяти'").first()));

// 3) both fail → one reply with error, message kept
gemini = [{ status: 429 }]; whisper = { text: '' };
calls.length = 0;
await voiceInTopic(12);
const err = calls.find((c) => c.method === 'sendMessage' && c.body.message_thread_id === THREAD && c.body.text.startsWith('🎙'));
assert.ok(err, 'error reply in topic');
assert.equal(err.body.reply_parameters.message_id, 12);
assert.ok(!calls.find((c) => c.method === 'deleteMessages'), 'voice kept');
assert.equal((await DB.prepare('SELECT count(*) c FROM todo_raw').first()).c, 0);

// 4) too big → error, no model call
fileBytes = new Uint8Array(800_000); fileBytes.set([0x4f, 0x67, 0x67, 0x53]);
calls.length = 0;
await voiceInTopic(13);
assert.ok(!calls.find((c) => c.method === 'GEMINI'));
assert.ok(calls.find((c) => c.method === 'sendMessage' && c.body.text.includes('Слишком длинная')));
fileBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]);

// 5) voice in DM → find with transcript text, then analysed
gemini = [{ text: 'Идея: снять таймлапс заката для рилса' }, { type: 'контент', title: 'Таймлапс заката', slug: 'timelapse', tags: ['рилс'], summary: 's', next_step: 'Снять таймлапс', use_for_me: 'u', post_draft: '', image_idea: '' }];
calls.length = 0;
await post({ message: { message_id: 20, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, voice: { file_id: 'DM1', duration: 5 }, date: now } });
const f = await DB.prepare('SELECT * FROM finds ORDER BY id DESC').first();
assert.equal(f.kind, 'voice');
assert.equal(f.text, '🎙 Идея: снять таймлапс заката для рилса');
assert.equal(f.status, 'done');
assert.ok(calls.filter((c) => c.method === 'GEMINI')[1].parts.at(-1).text.includes('таймлапс заката'), 'transcript in analysis prompt');

// 6) DM voice, transcription fails → find error, card edited
gemini = [{ status: 429 }]; whisper = { text: '' };
calls.length = 0;
await post({ message: { message_id: 21, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, video_note: { file_id: 'DM2', duration: 5 }, date: now } });
const f2 = await DB.prepare('SELECT * FROM finds ORDER BY id DESC').first();
assert.equal(f2.status, 'error'); assert.ok(f2.error.startsWith('🎙'));
assert.ok(calls.find((c) => c.method === 'editMessageText' && c.body.text.includes('🎙')));
console.log('STAGE2 OK');
