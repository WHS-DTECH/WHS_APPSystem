const { Pool } = require('pg');

const SCHOOL_DOMAIN = '@westlandhigh.school.nz';
const SCHOOL_EMAIL = /^[a-z0-9]+(?:[._][a-z0-9]+)*@westlandhigh\.school\.nz$/;
const MARKER = /GITHUB_REPO_URL\|\s*(https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})/g;

// The username part of the school email, without underscores, e.g. j_pinkerneil -> JPinkerneil.
function creditFromEmail(email) {
  const user = String(email || '').trim().toLowerCase().split('@')[0];
  return user.split(/[._]/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join('').slice(0, 40);
}

function parseGithubLinks(value) {
  return String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf('|');
    return separator < 0
      ? { project: '', url: line, paired: false }
      : { project: line.slice(0, separator).trim(), url: line.slice(separator + 1).trim(), paired: true };
  });
}

function githubOwner(url) {
  const owners = new Map();
  for (const link of parseGithubLinks(url)) {
    const normalised = normaliseRepoUrl(link.url);
    const match = normalised && normalised.match(/^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\//);
    if (match && !owners.has(match[1].toLowerCase())) owners.set(match[1].toLowerCase(), match[1]);
  }
  return owners.size === 1 ? [...owners.values()][0] : null;
}

function formatGithubLinks(value) {
  return parseGithubLinks(value).map(({ project, url }) => {
    const repo = url.replace(/^https:\/\/github\.com\//i, '');
    return project ? `${project} (${repo})` : repo;
  }).join(', ');
}

function normaliseRepoUrl(url) {
  const trimmed = String(url || '').trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const match = trimmed.match(/^https:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/i);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}

// Read-only lookup of the shared GitHub links a student saved in their DTECH Hub task lists.
function createDtechRecords({ env = process.env, pool = null } = {}) {
  let shared = pool;
  function db() {
    if (shared) return shared;
    if (!env.DTECH_DATABASE_URL) return null;
    if (env.DTECH_DATABASE_URL === env.DATABASE_URL) return null;
    shared = new Pool({
      connectionString: env.DTECH_DATABASE_URL,
      ssl: env.DTECH_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
      max: 2,
      connectionTimeoutMillis: 10000
    });
    return shared;
  }

  function collect(rows) {
    const seen = new Map();
    for (const row of rows) {
      for (const match of String(row.evidence || '').matchAll(MARKER)) {
        const url = normaliseRepoUrl(match[1]);
        const email = String(row.student_email || '').trim().toLowerCase();
        const key = `${email}|${String(url).toLowerCase()}`;
        if (url && !seen.has(key)) {
          seen.set(key, { url, project: row.name || row.project_id, yearLevel: row.year_level || '', email });
        }
      }
    }
    return [...seen.values()];
  }

  async function read(where, params) {
    const target = db();
    if (!target) return { unavailable: true, reason: 'DTECH_DATABASE_URL is not set for Global Control.', links: [] };
    try {
      const rows = (await target.query(
        `SELECT pi.project_id, pi.student_email, a.name, a.year_level, pi.evidence_steps::text AS evidence, pi.updated_at
         FROM project_interests pi LEFT JOIN activities a ON a.id::text = pi.project_id::text
         WHERE ${where} ORDER BY pi.updated_at DESC`, params
      )).rows;
      return { unavailable: false, links: collect(rows) };
    } catch (error) {
      console.warn('[student-builders] DTECH Hub lookup unavailable:', error.message);
      return { unavailable: true, reason: String(error.code ? `${error.code}: ${error.message}` : error.message).slice(0, 200), links: [] };
    }
  }

  async function githubLinks(email) {
    const result = await read('lower(pi.student_email) = lower($1)', [email]);
    return { ...result, links: result.links.map(({ email: _email, ...link }) => link) };
  }

  // Every shared GitHub link saved in any student's task lists, newest first.
  async function allGithubLinks() {
    return read("pi.evidence_steps::text LIKE '%GITHUB_REPO_URL|%'", []);
  }
  return { githubLinks, allGithubLinks };
}

module.exports = {
  createDtechRecords, creditFromEmail, formatGithubLinks, githubOwner, normaliseRepoUrl,
  parseGithubLinks, SCHOOL_DOMAIN, SCHOOL_EMAIL
};
