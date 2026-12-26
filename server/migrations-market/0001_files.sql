-- 프레임 마켓 files (server/src/market.js). Its own D1 database (binding MARKET_DB), apply with:
--   npx wrangler d1 migrations apply moment-cut-market --remote
CREATE TABLE IF NOT EXISTS market_files (
  item_id     TEXT    PRIMARY KEY CHECK (length(item_id) = 16),
  file        TEXT    NOT NULL,                     -- the momentcut-frame JSON (validated), ≤ MARKET_FILE_MAX_KB
  file_size   INTEGER NOT NULL,
  thumb       TEXT,                                 -- base64 JPEG preview made by the creator's app
  thumb_size  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
) WITHOUT ROWID;
-- 'bytes' = stored bytes of all files + thumbnails; 'up:<YYYY-MM-DD>' = uploads that UTC day.
CREATE TABLE IF NOT EXISTS market_counters (
  k  TEXT    PRIMARY KEY,
  n  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
