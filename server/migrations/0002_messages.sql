-- 사진 속 메시지 (voice message / video letter behind a QR code). Apply with:
--   npx wrangler d1 migrations apply moment-cut --remote
-- The recording itself is in Workers KV (binding MSG, key 'm:<id>', expires on its own); this is its record.

CREATE TABLE IF NOT EXISTS messages (
  id           TEXT    PRIMARY KEY CHECK (length(id) = 22),            -- 128-bit random, base64url
  owner_id     TEXT    NOT NULL,                                       -- firebase uid
  kind         TEXT    NOT NULL CHECK (kind IN ('voice', 'video')),
  mime         TEXT    NOT NULL CHECK (mime IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'video/webm', 'video/mp4')),
  size         INTEGER NOT NULL CHECK (size > 0),
  duration_ms  INTEGER,
  photo        TEXT,                                                   -- optional small JPEG (base64) for the play page
  photo_size   INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS messages_owner ON messages (owner_id, expires_at);
CREATE INDEX IF NOT EXISTS messages_expires ON messages (expires_at);

-- KV keys whose delete failed (e.g. the free 1,000 deletes/day were used up); the daily cron retries them.
CREATE TABLE IF NOT EXISTS kv_purge (
  key        TEXT    PRIMARY KEY,
  queued_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- Running totals for the storage caps (so an upload doesn't have to add up every row). The daily cron recomputes them.
CREATE TABLE IF NOT EXISTS msg_usage (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  bytes        INTEGER NOT NULL DEFAULT 0,                             -- recordings (KV)
  photo_bytes  INTEGER NOT NULL DEFAULT 0                              -- play-page photos (this database)
);
INSERT OR IGNORE INTO msg_usage (id, bytes, photo_bytes) VALUES (1, 0, 0);
