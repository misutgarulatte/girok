-- Tells this database apart from one that takes its place, where revs start over.
CREATE TABLE library (id TEXT NOT NULL) STRICT;
INSERT INTO library VALUES (lower(hex(randomblob(16))));
