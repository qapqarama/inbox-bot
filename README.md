# inbox-bot

A personal Telegram bot on Cloudflare Workers (free tier). I use it every day as an inbox and a to-do list.

I'm a video editor and assistant colorist, not a programmer. I built this with AI coding agents (Claude Code, Gemini): I described what I needed, tested it on my phone and asked for changes.

## What it does
- **Inbox for finds.** I forward a post, link, screenshot or voice note. A few seconds later the bot replies with a short breakdown: type, next step, how I can use it, a draft post.
- **To-do list in a Telegram forum topic.** I write tasks as plain messages; the bot parses them (dates, "tomorrow", "wait for client") into a pinned list and deletes my message. Edits like `2 done` or `3 friday` work in place.
- **Reminders and digests.** Morning plan at 10:00, what's left at 19:00, a digest of the day's finds at 21:00. Reminders come with buttons: done / +1 hour / tomorrow.
- **Mini app.** A Telegram Web App view of the same to-do list.
- **Export.** `/export` gives a zip of Markdown notes for my Obsidian/Google Drive inbox.

## Stack
Cloudflare Workers + D1 (SQLite) + cron triggers. Models: Gemini API (main, free tier), Claude API (optional), Cloudflare Workers AI as a free fallback. Plain JavaScript, no framework. Tests run on Node with a D1 mock (`npm test`).

## Setup
Detailed steps are in [README.ru.md](README.ru.md) (Russian). In short:
```sh
npm install
npx wrangler d1 create inbox-bot      # put the id into wrangler.toml
npx wrangler d1 execute inbox-bot --remote --file=schema.sql
npx wrangler secret put BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
npm run deploy
```
The bot's interface and prompts are in Russian.
