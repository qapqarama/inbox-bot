// Собирает app/index.html в src/app_html.js (воркер отдаёт его по /app). Запуск: node scripts/build-app.mjs
import fs from 'node:fs';
const root = new URL('..', import.meta.url);
const html = fs.readFileSync(new URL('app/index.html', root), 'utf8');
fs.writeFileSync(new URL('src/app_html.js', root), `// СГЕНЕРИРОВАНО из app/index.html — правь там и запусти node scripts/build-app.mjs\nexport default ${JSON.stringify(html)};\n`);
console.log('app_html.js', html.length, 'bytes');
