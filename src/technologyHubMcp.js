const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { authorizationHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/authorize.js');
const { tokenHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/token.js');
const { revocationHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/revoke.js');
const { metadataHandler } = require('@modelcontextprotocol/sdk/server/auth/handlers/metadata.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { createReadOnlyMcpProvider, mcpSettings } = require('./teacherPlannerMcp');
const { query: coreQuery } = require('./db');
const { createTechnologyHubEvidence, inputSchema, outputSchema } = require('./technologyHubEvidence');

const PREFIX = '/integrations/technology-hubs';
const MCP_PATH = PREFIX + '/mcp';
const SCOPE = 'technology-hubs:read';
const INSTRUCTIONS = 'Read-only HUB evidence for HOLA review. Preserve source statuses and date meanings. Only a confirmed activityDate suggests a month; a recorded activity term suggests a term; otherwise use Undated. Submission, review, planned and resource dates never prove when teaching occurred. Check availability, capabilities, warnings and every page before drawing conclusions. Resource-only and unavailable sources do not mean a quiet term. The HOLA alone chooses Top10 and Department Highlights; never write spreadsheets or select article content automatically.';

function createTechnologyHubMcpRouter({ env = process.env, dbQuery = coreQuery, data } = {}) {
  const router = express.Router();
  const metadataPath = '/.well-known/oauth-protected-resource' + MCP_PATH;
  const issuerMetadataPath = '/.well-known/oauth-authorization-server' + PREFIX;
  router.use((req, res, next) => {
    const path = req.path.replace(/\/$/, '');
    if (path !== PREFIX && !path.startsWith(PREFIX + '/') && path !== metadataPath && path !== issuerMetadataPath) return next('router');
    next();
  });
  const policy = { defaultSrc: ["'none'"], styleSrc: ["'self'"], formAction: ["'self'"],
    frameAncestors: ["'none'"], baseUri: ["'none'"] };
  router.use(helmet({ contentSecurityPolicy: { directives: policy } }));
  router.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); next(); });
  router.use(rateLimit({ windowMs: 60000, limit: 120 }));
  let settings;
  try { settings = mcpSettings(env, 'technology-hubs'); }
  catch {
    console.warn('Technology HUB MCP requires the HTTPS school origin.');
    router.use((req, res) => res.status(503).json({ error: 'Technology HUB MCP HTTPS origin is not configured.' }));
    return router;
  }
  const { origin, resource, callback } = settings, issuer = origin + PREFIX;
  router.use(issuerMetadataPath, metadataHandler({
    issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
    revocation_endpoint: issuer + '/oauth/revoke', response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE]
  }));
  router.use(metadataPath, metadataHandler({ resource: resource.href, authorization_servers: [issuer],
    scopes_supported: [SCOPE], resource_name: 'WHS Technology HUB Evidence' }));
  if (!callback) {
    router.all(MCP_PATH, (req, res) => res.status(401).set('WWW-Authenticate',
      `Bearer resource_metadata="${origin + metadataPath}", scope="${SCOPE}"`).json({ error: 'Configure the exact ChatGPT callback before linking.' }));
    router.use((req, res) => res.status(503).json({ error: 'Set TECHNOLOGY_HUBS_MCP_REDIRECT_URI to the exact ChatGPT callback in Render.' }));
    return router;
  }
  const reads = data || createTechnologyHubEvidence({ env, dbQuery });
  const provider = createReadOnlyMcpProvider({ query: dbQuery, authorizeUser: reads.authorizeUser,
    origin, resource, callback, integration: 'technology-hubs' });
  router.use(PREFIX, express.urlencoded({ extended: false, limit: '32kb' }), express.json({ limit: '32kb' }));
  router.use(PREFIX + '/oauth/authorize', helmet.contentSecurityPolicy({ directives: { ...policy,
    formAction: ["'self'", callback] } }), (req, res, next) => { res.set('Referrer-Policy', 'same-origin'); next(); },
  authorizationHandler({ provider }));
  router.use(PREFIX + '/oauth/token', tokenHandler({ provider }));
  router.use(PREFIX + '/oauth/revoke', revocationHandler({ provider }));
  router.use(MCP_PATH, requireBearerAuth({ verifier: provider, requiredScopes: [SCOPE],
    expectedResource: resource, resourceMetadataUrl: origin + metadataPath }));
  router.all(MCP_PATH, async (req, res, next) => {
    if (req.get('origin') && ![origin, 'https://chatgpt.com'].includes(req.get('origin'))) {
      return res.status(403).json({ error: 'Unapproved MCP request origin.' });
    }
    const server = new McpServer({ name: 'whs-technology-hubs', version: '1.0.0' }, { instructions: INSTRUCTIONS });
    server.registerTool('get_technology_hub_evidence', {
      description: 'Read paginated, privacy-safe HUB evidence for a year and optional term, discipline and exact class. FOOD activities are bookings/plans until an actual-cooking source is verified; resources are recipes. Sewing/Workshop currently expose resources only. DTECH reviews and tracker require the external operational source. Inspect capability and filter warnings; no student details or writes.',
      inputSchema, outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }, async args => {
      try {
        const result = outputSchema.parse(await reads.read(req.auth.extra.userId, args));
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch {
        console.error('Technology HUB MCP read rejected.');
        return { isError: true, content: [{ type: 'text', text: 'Current authorised school staff access to the requested HUB is required, or its authorisation service is unavailable.' }] };
      }
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true,
      enableDnsRebindingProtection: true, allowedHosts: [new URL(origin).host], allowedOrigins: [origin, 'https://chatgpt.com'] });
    res.once('close', () => server.close().catch(() => console.error('Technology HUB MCP transport cleanup failed.')));
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch {
      console.error('Technology HUB MCP transport failed.');
      if (res.headersSent) return next(new Error('Technology HUB MCP transport failed.'));
      res.status(500).json({ error: 'Technology HUB MCP request failed.' });
    }
  });
  router.use((error, req, res, next) => {
    console.error('Technology HUB MCP request rejected.');
    if (res.headersSent) return next(new Error('Technology HUB MCP request failed.'));
    res.status(error.type === 'entity.too.large' ? 413 : 500).json({ error: 'Technology HUB MCP request could not be processed.' });
  });
  return router;
}

module.exports = { createTechnologyHubMcpRouter, MCP_PATH, SCOPE, INSTRUCTIONS };
