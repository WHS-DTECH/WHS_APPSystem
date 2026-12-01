CREATE TABLE launchpad_visitors (
  browser_id uuid PRIMARY KEY,
  visits bigint NOT NULL DEFAULT 1 CHECK (visits > 0),
  last_seen timestamptz NOT NULL DEFAULT NOW()
);
