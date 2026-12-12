CREATE TABLE international_cutover_ready (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source_digest text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
