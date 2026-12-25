-- One row per note, including deleted ones. A note's contents live in R2 under "<id>/<token>".
-- Every accepted write takes the next rev, so devices can ask for what changed since the last one they saw.
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL UNIQUE,
  token TEXT NOT NULL,
  deleted INTEGER NOT NULL
) STRICT;
