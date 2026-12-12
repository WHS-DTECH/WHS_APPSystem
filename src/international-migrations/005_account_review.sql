CREATE TABLE international_account_reviews (
  uid text PRIMARY KEY,
  decision text NOT NULL CHECK (decision IN
    ('pending', 'current-student', 'former-student', 'parent-caregiver', 'other', 'needs-review')),
  revision bigint NOT NULL DEFAULT 0,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
