CREATE TABLE IF NOT EXISTS finds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  text TEXT,
  link TEXT,
  file_id TEXT,
  source TEXT,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  reply_id INTEGER,
  status TEXT NOT NULL DEFAULT 'new',
  type TEXT,
  title TEXT,
  slug TEXT,
  tags TEXT,
  summary TEXT,
  next_step TEXT,
  use_for_me TEXT,
  draft TEXT,
  image_idea TEXT,
  error TEXT,
  sent_to_drafts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  todo_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_finds_created ON finds (created_at);
CREATE INDEX IF NOT EXISTS idx_finds_status ON finds (status);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  expires INTEGER
);

-- ДЕЛА: сообщения из темы «Дела», ещё не разобранные
CREATE TABLE IF NOT EXISTS todo_raw (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- ДЕЛА: список
CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  bucket TEXT NOT NULL DEFAULT 'later',
  due_at INTEGER,
  due_has_time INTEGER NOT NULL DEFAULT 0,
  remind_at INTEGER,
  reminded INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  src TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER,
  wait_since INTEGER,
  wait_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_todos_status ON todos (status);
