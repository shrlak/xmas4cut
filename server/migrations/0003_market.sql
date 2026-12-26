-- 내 계정 · Moment Cut 크레딧 · 프레임 마켓 (server/src/account.js, wallet.js, market.js). Apply with:
--   npx wrangler d1 migrations apply moment-cut --remote
-- Frame files and thumbnails are NOT here: they live in the separate "moment-cut-market" database (migrations-market/).
-- Credits are whole numbers (1 크레딧 = ₩1 on the web price). Times are ms since the Unix epoch.

-- 개인 페이지. One row per real (non-anonymous) account; removed outright when the account is deleted.
CREATE TABLE IF NOT EXISTS profiles (
  uid               TEXT    PRIMARY KEY,
  display_name      TEXT    NOT NULL DEFAULT '',
  photo             TEXT,                                            -- base64 JPEG ≤ 64 KB (private: never shown to others)
  phone             TEXT    NOT NULL DEFAULT '',                     -- only if the user typed one; not verified
  contact_email     TEXT    NOT NULL DEFAULT '',                     -- separate from the login e-mail (Apple/Google/Kakao)
  birthday          TEXT    NOT NULL DEFAULT '',                     -- 'YYYY-MM-DD' or ''
  marketing_opt_in  INTEGER NOT NULL DEFAULT 0 CHECK (marketing_opt_in IN (0, 1)),
  marketing_opt_at  INTEGER,                                         -- when consent was last given or withdrawn
  bio               TEXT    NOT NULL DEFAULT '',
  seller_name       TEXT    NOT NULL DEFAULT '',                     -- public, on 프레임 마켓 listings and reviews
  seller_agreed_at  INTEGER,                                         -- seller terms accepted
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
) WITHOUT ROWID;

-- balance = prepaid credits (bought), earned = creators' sales income (정산 대기; payouts are OFF). Never below 0.
CREATE TABLE IF NOT EXISTS wallets (
  uid         TEXT    PRIMARY KEY,
  balance     INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  earned      INTEGER NOT NULL DEFAULT 0 CHECK (earned >= 0),
  updated_at  INTEGER NOT NULL
) WITHOUT ROWID;

-- Every credit movement, append-only. uid 'platform' = Moment Cut's commission. After an account deletion the uid is
-- replaced by a keyed pseudonym ('del_…'): payment records are kept 5 years (전자상거래법 시행령 제6조).
CREATE TABLE IF NOT EXISTS ledger (
  id             TEXT    PRIMARY KEY,
  uid            TEXT    NOT NULL,
  kind           TEXT    NOT NULL CHECK (kind IN ('topup', 'purchase', 'sale', 'commission', 'refund', 'clawback', 'adjust')),
  bucket         TEXT    NOT NULL CHECK (bucket IN ('balance', 'earned', 'platform')),
  amount         INTEGER NOT NULL,                                   -- signed credits (NOT NULL is also the purchase guard)
  balance_after  INTEGER,
  ref            TEXT,                                               -- top-up order id or sale id
  idem           TEXT,                                               -- idempotency key, unique per uid
  test           INTEGER NOT NULL DEFAULT 1 CHECK (test IN (0, 1)),  -- 1 = made while PAYMENT_MODE was "test"
  memo           TEXT    NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_idem ON ledger (uid, idem) WHERE idem IS NOT NULL;
CREATE INDEX IF NOT EXISTS ledger_uid ON ledger (uid, created_at);
CREATE INDEX IF NOT EXISTS ledger_kind ON ledger (kind, created_at);

-- Credit top-ups: web (Stripe Checkout, test mode), in-app (RevenueCat consumables) and the test-only button.
CREATE TABLE IF NOT EXISTS topups (
  id            TEXT    PRIMARY KEY,                                  -- 'o_…'
  uid           TEXT    NOT NULL,
  package_id    TEXT    NOT NULL,
  credits       INTEGER NOT NULL CHECK (credits > 0),
  price         INTEGER NOT NULL CHECK (price >= 0),                 -- KRW, VAT included
  currency      TEXT    NOT NULL DEFAULT 'krw',
  provider      TEXT    NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'test')),
  provider_ref  TEXT,                                                -- Checkout Session id / store transaction id
  payment_ref   TEXT,                                                -- Stripe PaymentIntent id (refunds)
  store         TEXT,
  status        TEXT    NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'refunding', 'refunded')),
  livemode      INTEGER NOT NULL DEFAULT 0 CHECK (livemode IN (0, 1)),
  created_at    INTEGER NOT NULL,
  paid_at       INTEGER,
  refunded_at   INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS topups_ref ON topups (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS topups_uid ON topups (uid, created_at);
CREATE INDEX IF NOT EXISTS topups_payment ON topups (payment_ref) WHERE payment_ref IS NOT NULL;

-- 프레임 마켓 listings. status: live · hidden (admin or auto after reports) · blocked (taken down: no downloads) · deleted.
CREATE TABLE IF NOT EXISTS market_items (
  id           TEXT    PRIMARY KEY CHECK (length(id) = 16),
  seller_id    TEXT    NOT NULL,
  seller_name  TEXT    NOT NULL,
  title        TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  tags         TEXT    NOT NULL DEFAULT '',                          -- comma-separated, lower case
  edition      TEXT    NOT NULL,
  layout       TEXT    NOT NULL CHECK (layout IN ('strip', 'wide', 'square')),
  price        INTEGER NOT NULL CHECK (price >= 0),                  -- credits; 0 = 무료 나눔
  preview_cfg  TEXT    NOT NULL,                                     -- the frame cfg without pictures (client-side preview)
  pictures     INTEGER NOT NULL DEFAULT 0,                           -- frame pictures + logo inside the file
  status       TEXT    NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'hidden', 'blocked', 'deleted')),
  flagged      INTEGER NOT NULL DEFAULT 0,
  reports      INTEGER NOT NULL DEFAULT 0,
  sales        INTEGER NOT NULL DEFAULT 0,
  likes        INTEGER NOT NULL DEFAULT 0,
  rating_sum   INTEGER NOT NULL DEFAULT 0,
  rating_n     INTEGER NOT NULL DEFAULT 0,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS market_new ON market_items (status, created_at);
CREATE INDEX IF NOT EXISTS market_seller ON market_items (seller_id);
CREATE INDEX IF NOT EXISTS market_edition ON market_items (status, edition, created_at);

CREATE TABLE IF NOT EXISTS market_licenses (
  item_id     TEXT    NOT NULL,
  uid         TEXT    NOT NULL,
  price       INTEGER NOT NULL,
  sale_id     TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (item_id, uid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_licenses_uid ON market_licenses (uid, created_at);

-- One row per paid sale: the split as it was at that moment (commission_bps is configurable, MARKET_COMMISSION_BPS).
CREATE TABLE IF NOT EXISTS market_sales (
  id              TEXT    PRIMARY KEY,
  item_id         TEXT    NOT NULL,
  buyer_id        TEXT    NOT NULL,
  seller_id       TEXT    NOT NULL,
  price           INTEGER NOT NULL,
  commission_bps  INTEGER NOT NULL,
  fee             INTEGER NOT NULL,                                  -- platform commission (credits)
  share           INTEGER NOT NULL,                                  -- creator's share (credits), price = fee + share
  test            INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  CHECK (fee >= 0 AND share >= 0 AND fee + share = price)
);
CREATE INDEX IF NOT EXISTS market_sales_seller ON market_sales (seller_id, created_at);
CREATE INDEX IF NOT EXISTS market_sales_item ON market_sales (item_id);

CREATE TABLE IF NOT EXISTS market_likes (
  item_id     TEXT    NOT NULL,
  uid         TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (item_id, uid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_likes_uid ON market_likes (uid);

CREATE TABLE IF NOT EXISTS market_reviews (
  item_id     TEXT    NOT NULL,
  uid         TEXT    NOT NULL,
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body        TEXT    NOT NULL DEFAULT '',
  author      TEXT    NOT NULL DEFAULT '',                           -- seller name or '구매자' (never the profile name)
  hidden      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (item_id, uid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_reviews_uid ON market_reviews (uid);

CREATE TABLE IF NOT EXISTS market_reports (
  id           TEXT    PRIMARY KEY,
  item_id      TEXT    NOT NULL,
  uid          TEXT    NOT NULL,
  reason       TEXT    NOT NULL CHECK (reason IN ('copyright', 'offensive', 'spam', 'personal', 'other')),
  note         TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  resolved_at  INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS market_reports_once ON market_reports (item_id, uid);
