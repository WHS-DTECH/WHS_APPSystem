CREATE TABLE trello_user_connections (
  owner_id uuid PRIMARY KEY REFERENCES users(id),
  source text NOT NULL CHECK (source = 'legacy_environment'),
  encrypted_configuration text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);
