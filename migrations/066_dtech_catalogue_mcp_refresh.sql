ALTER TABLE dtech_catalogue_mcp_codes
  ADD COLUMN offline_access boolean NOT NULL DEFAULT false;

CREATE TABLE dtech_catalogue_mcp_token_families (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

ALTER TABLE dtech_catalogue_mcp_grants
  ADD COLUMN family_id uuid REFERENCES dtech_catalogue_mcp_token_families(id) ON DELETE CASCADE;

CREATE INDEX dtech_catalogue_mcp_grants_family_idx ON dtech_catalogue_mcp_grants(family_id);

CREATE TABLE dtech_catalogue_mcp_refresh_tokens (
  token_hash text PRIMARY KEY,
  family_id uuid NOT NULL UNIQUE REFERENCES dtech_catalogue_mcp_token_families(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (client_id = 'dtech-catalogue-chatgpt'),
  resource text NOT NULL,
  offline_access boolean NOT NULL,
  expires_at timestamptz NOT NULL
);
