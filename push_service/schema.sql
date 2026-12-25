-- Times are in milliseconds, days are UTC dates. No table holds a message or a network address.
CREATE TABLE passes (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  renewed_at INTEGER NOT NULL,
  used_on TEXT NOT NULL,
  -- Apple accepted a message for this pass.
  proven INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE addresses (
  hash TEXT PRIMARY KEY,
  pass_id TEXT NOT NULL REFERENCES passes(id),
  kind TEXT NOT NULL CHECK (kind IN ('alert', 'card_start', 'card_update')),
  token TEXT NOT NULL,
  renewed_at INTEGER NOT NULL,
  -- Empty means never paused. A time in the past means that the address was paused once.
  paused_until INTEGER,
  UNIQUE (pass_id, kind)
);
CREATE INDEX addresses_token ON addresses(token);
-- The subject is the hash of an Apple token, or the new passes of the day.
CREATE TABLE counts (
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (day, subject)
);
