-- Keep one running total instead of per-country counts. votes.country is still recorded;
-- per-country numbers can be computed from votes when needed.
-- ver increases on every change so the live tally and pages can ignore stale updates.
CREATE TABLE total (
  id  INTEGER PRIMARY KEY CHECK (id = 1),
  n   INTEGER NOT NULL,
  ver INTEGER NOT NULL
);
INSERT INTO total (id, n, ver) SELECT 1, COUNT(*), COUNT(*) FROM votes;

DROP TRIGGER votes_after_insert;
DROP TRIGGER votes_after_delete;
DROP TABLE country_counts;

CREATE TRIGGER votes_after_insert AFTER INSERT ON votes BEGIN
  UPDATE total SET n = n + 1, ver = ver + 1 WHERE id = 1;
END;

CREATE TRIGGER votes_after_delete AFTER DELETE ON votes BEGIN
  UPDATE total SET n = n - 1, ver = ver + 1 WHERE id = 1;
END;
