const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { authorizationHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/authorize.js');
const { tokenHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/token.js');
const { revocationHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/revoke.js');
const { metadataHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/metadata.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { createReadOnlyMcpProvider, mcpSettings, chatGptMcpCallback } = require('./teacherPlannerMcp');
const { authorisedModuleUser } = require('./moduleIdentity');
const { query: coreQuery } = require('./db');

const PREFIX = '/integrations/learning-area-manager';
const MCP_PATH = PREFIX + '/mcp';
const SCOPE = 'learning-area:read';
const CLIENT_ID = 'learning-area-manager-chatgpt';

async function authorizeLearningAreaUser(id, dbQuery = coreQuery) {
  const setup = (await dbQuery(`SELECT s.access_policy,s.version FROM module_builder_mcp_setups s
    JOIN module_builder_projects p ON p.id=s.project_id
    WHERE p.slug=$1 AND p.stage IN ('draft','development','released') AND s.status='enabled'`, ['whs-learning-area-manager'])).rows[0];
  if (!setup || !['admins', 'leaders'].includes(setup.access_policy)) return undefined;
  const user = await authorisedModuleUser(id, 'whs-learning-area-manager', dbQuery);
  if (!user) return undefined;
  return user.roles.includes('ADMIN') || (setup.access_policy === 'leaders' && user.module_roles?.includes('lead-teacher'))
    ? { ...user, mcpSetupVersion: setup.version } : undefined;
}

function createLearningAreaManagerMcpRouter({ env = process.env, dbQuery = coreQuery, authorizeUser } = {}) {
  const router = express.Router();
  const metadataPath = '/.well-known/oauth-protected-resource' + MCP_PATH;
  const issuerMetadataPath = '/.well-known/oauth-authorization-server' + PREFIX;
  router.use((req, res, next) => {
    const target = req.path.replace(/\/$/, '');
    if (target !== PREFIX && !target.startsWith(PREFIX + '/') && target !== metadataPath && target !== issuerMetadataPath) return next('router');
    next();
  });
  const policy = { defaultSrc: ["'none'"], styleSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'none'"] };
  router.use(helmet({ contentSecurityPolicy: { directives: policy } }));
  router.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); next(); });
  router.use(rateLimit({ windowMs: 60000, limit: 120 }));
  let configured;
  try { configured = mcpSettings({ ...env, LEARNING_AREA_MANAGER_MCP_REDIRECT_URI: undefined }, 'learning-area-manager'); }
  catch {
    console.warn('Learning Area Manager MCP is disabled: configure its HTTPS origin and exact ChatGPT redirect URI.');
    router.use((req, res) => res.status(503).json({ error: 'Learning Area Manager MCP HTTPS origin or callback is invalid.' }));
    return router;
  }
  const { origin, resource } = configured;
  const issuer = origin + PREFIX;
  router.use(issuerMetadataPath, metadataHandler({
    issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
    revocation_endpoint: issuer + '/oauth/revoke', response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: [SCOPE]
  }));
  router.use(metadataPath, metadataHandler({ resource: resource.href, authorization_servers: [issuer],
    scopes_supported: [SCOPE], resource_name: 'WHS Learning Area Manager' }));
  router.use(PREFIX, express.urlencoded({ extended: false, limit: '32kb' }), express.json({ limit: '32kb' }));
  router.use(PREFIX + '/oauth/authorize', rateLimit({ windowMs: 15 * 60 * 1000, limit: 100 }));
  router.use(PREFIX + '/oauth/token', rateLimit({ windowMs: 15 * 60 * 1000, limit: 50 }));
  router.use(PREFIX + '/oauth/revoke', rateLimit({ windowMs: 15 * 60 * 1000, limit: 50 }));
  router.use(PREFIX, async (req, res, next) => {
    try {
      const setup = (await dbQuery(`SELECT s.callback_uri,s.version FROM module_builder_mcp_setups s
        JOIN module_builder_projects p ON p.id=s.project_id
        WHERE p.slug=$1 AND p.stage IN ('draft','development','released') AND s.status='enabled'`, ['whs-learning-area-manager'])).rows[0];
      const value = setup && (setup.callback_uri ?? env.LEARNING_AREA_MANAGER_MCP_REDIRECT_URI);
      if (!value) {
        if (req.path.replace(/\/$/, '') === '/mcp') {
          return res.status(401).set('WWW-Authenticate',
            `Bearer resource_metadata="${origin + metadataPath}", scope="${SCOPE}"`).json({ error: 'Enable the connector and configure the exact ChatGPT callback in Module Builder.' });
        }
        return res.status(503).json({ error: 'Enable the connector and configure the exact ChatGPT callback in Module Builder.' });
      }
      const callback = chatGptMcpCallback(value);
      if (setup.callback_uri !== null && callback !== value) throw new Error('Invalid callback configuration.');
      const currentUser = authorizeUser || (id => authorizeLearningAreaUser(id, dbQuery));
      const provider = createReadOnlyMcpProvider({ query: dbQuery,
        authorizeUser: async id => {
          const user = await currentUser(id);
          return user && user.mcpSetupVersion === setup.version ? user : undefined;
        },
        origin, resource, callback, integration: 'learning-area-manager' });
      req.learningAreaMcp = { callback, provider };
      next();
    } catch (error) {
      console.error('Learning Area Manager MCP callback configuration could not be loaded or validated.');
      res.status(503).json({ error: 'Learning Area Manager MCP configuration is unavailable. Contact an administrator.' });
    }
  });
  router.use(PREFIX + '/oauth/authorize',
    (req, res, next) => helmet.contentSecurityPolicy({ directives: { ...policy, formAction: ["'self'", req.learningAreaMcp.callback] } })(req, res, next),
    (req, res, next) => { res.set('Referrer-Policy', 'same-origin'); next(); },
    (req, res, next) => authorizationHandler({ provider: req.learningAreaMcp.provider, rateLimit: false })(req, res, next));
  router.use(PREFIX + '/oauth/token', (req, res, next) => tokenHandler({ provider: req.learningAreaMcp.provider, rateLimit: false })(req, res, next));
  router.use(PREFIX + '/oauth/revoke', (req, res, next) => revocationHandler({ provider: req.learningAreaMcp.provider, rateLimit: false })(req, res, next));
  router.use(MCP_PATH, (req, res, next) => requireBearerAuth({ verifier: req.learningAreaMcp.provider, requiredScopes: [SCOPE],
    expectedResource: resource, resourceMetadataUrl: origin + metadataPath })(req, res, next));
  router.all(MCP_PATH, async (req, res, next) => {
    if (req.get('origin') && ![origin, 'https://chatgpt.com'].includes(req.get('origin'))) {
      return res.status(403).json({ error: 'Unapproved MCP request origin.' });
    }
    const server = new McpServer({ name: 'whs-learning-area-manager', version: '1.0.0' }, {
      instructions: 'This is a read-only status-only connector. Tasks, resources, calendar, Trello and Teacher Planner data are not connected. Do not infer that no work exists from unavailable sources. No writes are supported.'
    });
    server.registerTool('get_learning_area_connection_status', {
      description: 'Report which Learning Area Manager data sources are connected to this MCP. This does not read or count tasks.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        availability: z.literal('not_connected'),
        message: z.string()
      }).strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async () => {
      const result = { availability: 'not_connected', message: 'Task, resource and calendar readers are not implemented. Trello and Teacher Planner remain separate. This does not mean there are no outstanding tasks.' };
      return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true,
      enableDnsRebindingProtection: true, allowedHosts: [new URL(origin).host], allowedOrigins: [origin, 'https://chatgpt.com'] });
    res.once('close', () => server.close().catch(() => console.error('Learning Area Manager MCP transport cleanup failed.')));
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch {
      console.error('Learning Area Manager MCP transport failed.');
      if (res.headersSent) return next(new Error('Learning Area Manager MCP transport failed.'));
      res.status(500).json({ error: 'Learning Area Manager MCP request failed.' });
    }
  });
  router.use((error, req, res, next) => {
    console.error('Learning Area Manager MCP request rejected.');
    if (res.headersSent) return next(new Error('Learning Area Manager MCP request failed.'));
    res.status(error.type === 'entity.too.large' ? 413 : 500).json({ error: 'Learning Area Manager MCP request could not be processed.' });
  });
  return router;
}

module.exports = { createLearningAreaManagerMcpRouter, authorizeLearningAreaUser, MCP_PATH, CLIENT_ID };
