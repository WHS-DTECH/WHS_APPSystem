CREATE TABLE module_builder_mcp_setups (
  project_id uuid PRIMARY KEY REFERENCES module_builder_projects(id),
  status text NOT NULL CHECK (status IN ('disabled', 'review_required', 'enabled')),
  access_policy text NOT NULL CHECK (access_policy IN ('admins', 'leaders')),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE learning_area_manager_mcp_codes (
  code_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (client_id = 'learning-area-manager-chatgpt'),
  redirect_uri text NOT NULL,
  challenge text NOT NULL,
  resource text NOT NULL,
  setup_version uuid NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT NOW() + INTERVAL '5 minutes'
);

CREATE TABLE learning_area_manager_mcp_grants (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (client_id = 'learning-area-manager-chatgpt'),
  resource text NOT NULL,
  scope text NOT NULL CHECK (scope = 'learning-area:read'),
  setup_version uuid NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT NOW() + INTERVAL '8 hours'
);
