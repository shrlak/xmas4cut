-- Moment Cut server database (Cloudflare D1 / SQLite). Apply with:
--   npx wrangler d1 migrations apply moment-cut --remote
-- Only the Worker reads or writes this database; there is no client access at all.
-- Times are milliseconds since the Unix epoch (INTEGER).

-- Fixed-window rate-limit counters. subject = 'u:<firebase uid>' or 'ip:<salted sha256 of the IP>'.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket        TEXT    NOT NULL,
  subject       TEXT    NOT NULL,
  window_start  INTEGER NOT NULL,
  hits          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, subject, window_start)
) WITHOUT ROWID;

-- 같이 찍기 (duo) and 손님 갤러리 (gallery) rooms.
CREATE TABLE IF NOT EXISTS rooms (
  id          TEXT    PRIMARY KEY,                                   -- uuid
  kind        TEXT    NOT NULL CHECK (kind IN ('duo', 'gallery')),
  code        TEXT    NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^0-9]*'),
  peer_id     TEXT    NOT NULL UNIQUE CHECK (length(peer_id) = 34 AND peer_id GLOB 'mc*'),
  host_id     TEXT    NOT NULL,                                      -- firebase uid
  max_guests  INTEGER CHECK (max_guests IS NULL OR max_guests > 0),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  closed_at   INTEGER
);
-- A code is unique among rooms that are not closed (expired rooms are closed lazily before each create).
CREATE UNIQUE INDEX IF NOT EXISTS rooms_open_code ON rooms (code) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS rooms_host ON rooms (host_id);

CREATE TABLE IF NOT EXISTS room_guests (
  room_id    TEXT    NOT NULL,
  guest      TEXT    NOT NULL,                                       -- 'u:<uid>' or 'ip:<hash>' (guests without a session)
  joined_at  INTEGER NOT NULL,
  PRIMARY KEY (room_id, guest)
) WITHOUT ROWID;

-- Paid entitlements, written only by the RevenueCat webhook (or a RevenueCat REST re-sync).
CREATE TABLE IF NOT EXISTS entitlements (
  user_id      TEXT    NOT NULL,
  entitlement  TEXT    NOT NULL CHECK (length(entitlement) BETWEEN 1 AND 64),
  expires_at   INTEGER,                                              -- NULL = no expiry
  product_id   TEXT,
  store        TEXT,
  environment  TEXT,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, entitlement)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS revenuecat_events (
  id           TEXT    PRIMARY KEY,
  type         TEXT,
  users        INTEGER,
  received_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- One-time login tickets (OAuth broker → app). id = sha256 of the ticket; challenge = S256 of the app's verifier.
CREATE TABLE IF NOT EXISTS auth_tickets (
  id          TEXT    PRIMARY KEY,
  challenge   TEXT    NOT NULL,
  provider    TEXT    NOT NULL,
  result      TEXT    NOT NULL,                                      -- JSON, at most ~3 minutes old
  expires_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- Kakao account id → Firebase uid (custom-token users).
CREATE TABLE IF NOT EXISTS kakao_users (
  kakao_id    TEXT    PRIMARY KEY,
  uid         TEXT    NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL
);

-- Recently deleted accounts: their still-valid ID tokens (≤ 1 h) are refused.
CREATE TABLE IF NOT EXISTS deleted_users (
  uid         TEXT    PRIMARY KEY,
  deleted_at  INTEGER NOT NULL
) WITHOUT ROWID;
