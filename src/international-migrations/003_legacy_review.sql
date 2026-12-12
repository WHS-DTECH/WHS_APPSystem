CREATE TABLE international_legacy_documents (
  collection text NOT NULL,
  document_id text NOT NULL,
  payload jsonb NOT NULL,
  source_version text NOT NULL,
  PRIMARY KEY (collection, document_id)
);

CREATE TABLE international_legacy_capture (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source_digest text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE international_legacy_import (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  imported_at timestamptz NOT NULL DEFAULT now()
);
