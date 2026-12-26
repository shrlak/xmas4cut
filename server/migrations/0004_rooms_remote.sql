-- Allow the 'remote' room kind (📱 폰으로 셔터, 6-digit code → secret peer id).
-- rooms table is rebuilt with the same columns and indexes.
PRAGMA defer_foreign_keys = true;
CREATE TABLE rooms_new (
  id          TEXT    PRIMARY KEY,
  kind        TEXT    NOT NULL CHECK (kind IN ('duo', 'gallery', 'remote')),
  code        TEXT    NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^0-9]*'),
  peer_id     TEXT    NOT NULL UNIQUE CHECK (length(peer_id) = 34 AND peer_id GLOB 'mc*'),
  host_id     TEXT    NOT NULL,
  max_guests  INTEGER CHECK (max_guests IS NULL OR max_guests > 0),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  closed_at   INTEGER
);
INSERT INTO rooms_new (id, kind, code, peer_id, host_id, max_guests, created_at, expires_at, closed_at)
  SELECT id, kind, code, peer_id, host_id, max_guests, created_at, expires_at, closed_at FROM rooms;
DROP TABLE rooms;
ALTER TABLE rooms_new RENAME TO rooms;
CREATE UNIQUE INDEX IF NOT EXISTS rooms_open_code ON rooms (code) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS rooms_host ON rooms (host_id);
