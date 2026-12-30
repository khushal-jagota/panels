-- Times are in milliseconds, days are UTC dates. No table holds a message or a network address.
CREATE TABLE passes (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  -- The hash of the alert token, which the phone proved. All limits of a phone use it.
  phone TEXT NOT NULL,
  revision INTEGER NOT NULL,
  renewed_at INTEGER NOT NULL,
  used_on TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX passes_phone ON passes(phone);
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
-- The subject is a phone with a kind of address, its new passes or its renewals, an alert token that asked for a proof,
-- or one of the three totals of the service.
CREATE TABLE counts (
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (day, subject)
);
