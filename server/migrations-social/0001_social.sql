-- 릴레이 네컷 + 선물 링크 (server/src/relay.js, server/src/gift.js). Their own D1 database (binding SOCIAL_DB), apply with:
--   npx wrangler d1 migrations apply moment-cut-social --remote
CREATE TABLE IF NOT EXISTS relays (
  id          TEXT    PRIMARY KEY CHECK (length(id) = 22),
  host_id     TEXT    NOT NULL,
  title       TEXT    NOT NULL DEFAULT '',
  cfg         TEXT    NOT NULL,                           -- the frame (portable cfg JSON, ≤ 48 KB)
  slots       INTEGER NOT NULL DEFAULT 4,                 -- photos in the layout: 4, 6 or 9
  multi       INTEGER NOT NULL DEFAULT 0,                 -- 1 = one person may fill more than one slot
  cut_count   INTEGER NOT NULL DEFAULT 0,
  bytes       INTEGER NOT NULL DEFAULT 0,                 -- stored (base64) bytes of its cuts
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  closed_at   INTEGER,                                    -- host closed it (finished with what is there)
  done_at     INTEGER                                     -- every slot filled
);
CREATE INDEX IF NOT EXISTS relays_host ON relays (host_id);
CREATE INDEX IF NOT EXISTS relays_expires ON relays (expires_at);

CREATE TABLE IF NOT EXISTS relay_cuts (
  relay_id    TEXT    NOT NULL,
  slot        INTEGER NOT NULL CHECK (slot >= 0 AND slot < 12),
  id          TEXT    NOT NULL CHECK (length(id) = 16),
  author      TEXT    NOT NULL,                           -- Firebase uid of the friend who took it
  name        TEXT    NOT NULL DEFAULT '',
  w           INTEGER NOT NULL,
  h           INTEGER NOT NULL,
  size        INTEGER NOT NULL,
  stored      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  data        TEXT    NOT NULL,                           -- base64 JPEG
  PRIMARY KEY (relay_id, slot)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS relay_cuts_author ON relay_cuts (author);

CREATE TABLE IF NOT EXISTS gifts (
  id          TEXT    PRIMARY KEY CHECK (length(id) = 22),
  owner_id    TEXT    NOT NULL,
  note        TEXT    NOT NULL DEFAULT '',
  from_name   TEXT    NOT NULL DEFAULT '',
  cover       TEXT    NOT NULL DEFAULT 'gold',
  w           INTEGER NOT NULL,
  h           INTEGER NOT NULL,
  size        INTEGER NOT NULL,
  stored      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  opened_at   INTEGER,
  data        TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS gifts_owner ON gifts (owner_id);
CREATE INDEX IF NOT EXISTS gifts_expires ON gifts (expires_at);

-- 'bytes' = stored bytes of all relay cuts and gifts; 'up:<YYYY-MM-DD>' = uploads that UTC day.
CREATE TABLE IF NOT EXISTS social_counters (
  k  TEXT    PRIMARY KEY,
  n  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
