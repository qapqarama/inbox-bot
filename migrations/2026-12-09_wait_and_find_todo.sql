-- Этап 1: статус «⏳ жду» и связь находка → дело.
ALTER TABLE todos ADD COLUMN wait_since INTEGER;
ALTER TABLE todos ADD COLUMN wait_note TEXT;
ALTER TABLE finds ADD COLUMN todo_id INTEGER;
