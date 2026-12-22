-- `removed` keeps the id, so nobody can publish it again.
CREATE TABLE packages (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  package TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX packages_newest ON packages(published_at DESC) WHERE removed = 0;
CREATE TABLE senders (
  day TEXT NOT NULL,
  address TEXT NOT NULL,
  publishes INTEGER NOT NULL,
  PRIMARY KEY (day, address)
);
