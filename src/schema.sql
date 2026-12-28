CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  board TEXT NOT NULL,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  image TEXT,
  author TEXT NOT NULL,
  created INTEGER NOT NULL,
  edited INTEGER
);
CREATE INDEX IF NOT EXISTS notes_by_board ON notes (board, created);
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  base64 TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  note TEXT NOT NULL,
  reporter TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (note, reporter)
);
