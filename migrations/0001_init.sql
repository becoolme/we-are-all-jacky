-- One row per anonymous voter. voter_id is a random id kept in an HttpOnly cookie;
-- ip_hash is an HMAC of the IP (salted with a secret), used only for abuse limits.
CREATE TABLE votes (
  voter_id TEXT PRIMARY KEY,
  country  TEXT NOT NULL,
  ip_hash  TEXT NOT NULL
);
CREATE INDEX votes_ip_hash ON votes(ip_hash);

-- Running totals per country, kept in step by triggers.
-- ver increases on every change so the Durable Object can ignore out-of-order updates.
CREATE TABLE country_counts (
  country TEXT PRIMARY KEY,
  n       INTEGER NOT NULL DEFAULT 0,
  ver     INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER votes_after_insert AFTER INSERT ON votes BEGIN
  INSERT INTO country_counts (country, n, ver) VALUES (NEW.country, 1, 1)
  ON CONFLICT(country) DO UPDATE SET n = n + 1, ver = ver + 1;
END;

CREATE TRIGGER votes_after_delete AFTER DELETE ON votes BEGIN
  UPDATE country_counts SET n = n - 1, ver = ver + 1 WHERE country = OLD.country;
END;
