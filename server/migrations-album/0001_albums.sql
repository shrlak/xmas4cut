-- 공유 앨범 (server/src/album.js). Its own D1 database (binding ALBUM_DB), apply with:
--   npx wrangler d1 migrations apply moment-cut-album --remote
CREATE TABLE IF NOT EXISTS albums (
  id           TEXT    PRIMARY KEY CHECK (length(id) = 22),
  owner_id     TEXT    NOT NULL,
  title        TEXT    NOT NULL DEFAULT '',
  event_type   TEXT    NOT NULL DEFAULT 'other',
  event_date   TEXT    NOT NULL DEFAULT '',
  phrase       TEXT    NOT NULL DEFAULT '',
  photo_count  INTEGER NOT NULL DEFAULT 0,
  bytes        INTEGER NOT NULL DEFAULT 0,                -- stored (base64) bytes of its photos
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS albums_owner ON albums (owner_id);
CREATE INDEX IF NOT EXISTS albums_expires ON albums (expires_at);

CREATE TABLE IF NOT EXISTS album_photos (
  album_id    TEXT    NOT NULL,
  id          TEXT    NOT NULL CHECK (length(id) = 16),
  w           INTEGER NOT NULL,
  h           INTEGER NOT NULL,
  size        INTEGER NOT NULL,                           -- JPEG bytes
  stored      INTEGER NOT NULL,                           -- length of data (base64)
  created_at  INTEGER NOT NULL,
  data        TEXT    NOT NULL,                           -- base64 JPEG (≤ 600 KB → ≤ ~820,000 chars; row limit 2 MB)
  PRIMARY KEY (album_id, id)
) WITHOUT ROWID;

-- 'bytes' = stored bytes of all photos; 'up:<YYYY-MM-DD>' = uploads that UTC day.
CREATE TABLE IF NOT EXISTS album_counters (
  k  TEXT    PRIMARY KEY,
  n  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
