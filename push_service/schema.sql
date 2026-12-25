-- Times are in milliseconds, days are UTC dates. No table holds a message or a network address.
CREATE TABLE passes (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  renewed_at INTEGER NOT NULL,
  used_on TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX passes_used ON passes(used_on);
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
CREATE TABLE counts (
  day TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  sends INTEGER NOT NULL,
  PRIMARY KEY (day, token_hash)
);
