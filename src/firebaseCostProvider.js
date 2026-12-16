const { google } = require('googleapis');

function billingUnits(value) {
  if (typeof value !== 'string' || value.length > 50) return null;
  const match = value.match(/^(-?)(\d+)(?:\.(\d{1,9}))?$/);
  if (!match) return null;
  const units = BigInt(match[2]) * 1000000000n + BigInt((match[3] || '').padEnd(9, '0'));
  return match[1] ? -units : units;
}

function formatAmount(units) {
  const cents = ((units < 0n ? -units : units) + 5000000n) / 10000000n;
  return `${units < 0n && cents ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

function createFirebaseCostProvider({ env, now, CostReportError, request } = {}) {
  const fail = message => { throw new CostReportError(message); };
  return async function firebase() {
    let account;
    try { account = JSON.parse(env.INFRA_COST_GOOGLE_SERVICE_ACCOUNT || ''); }
    catch { return fail('Firebase reporting service account is not configured or is invalid.'); }
    if (!account || account.type !== 'service_account' || typeof account.client_email !== 'string' || !account.client_email ||
        typeof account.private_key !== 'string' || !account.private_key) {
      return fail('Firebase reporting service account is not configured or is invalid.');
    }
    let call = request;
    if (!call) {
      const auth = new google.auth.GoogleAuth({
        credentials: { type: 'service_account', client_email: account.client_email, private_key: account.private_key },
        scopes: ['https://www.googleapis.com/auth/cloud-platform.read-only', 'https://www.googleapis.com/auth/cloud-billing.readonly']
      });
      call = async options => {
        try {
          const client = await auth.getClient();
          return (await client.request({ ...options, timeout: 20000, retry: false, maxRedirects: 0 })).data;
        } catch (error) {
          const status = Number(error.response?.status);
          throw new CostReportError(Number.isInteger(status)
            ? `Google reporting returned HTTP ${status}. Check reporting permissions and API configuration.`
            : 'Google reporting request failed. Check reporting credentials and connectivity.');
        }
      };
    }

    const projects = [], ids = new Set(), pages = new Set();
    let pageToken;
    for (let page = 0; page < 100; page++) {
      const data = await call({ url: 'https://firebase.googleapis.com/v1beta1/projects',
        method: 'GET', params: { pageSize: 100, ...(pageToken ? { pageToken } : {}) } });
      if (!data || (data.results !== undefined && !Array.isArray(data.results)) ||
          (data.nextPageToken !== undefined && typeof data.nextPageToken !== 'string')) fail('Firebase project inventory response was invalid.');
      for (const project of data.results || []) {
        if (!project || typeof project.projectId !== 'string' || !project.projectId || project.projectId.length > 255 || /[\x00-\x1f\x7f]/.test(project.projectId) ||
            (project.displayName !== undefined && typeof project.displayName !== 'string')) {
          fail('Firebase project inventory contained an invalid project.');
        }
        if (!ids.has(project.projectId)) {
          ids.add(project.projectId);
          projects.push({ id: project.projectId, name: (project.displayName || project.projectId).slice(0, 200), costs: null });
        }
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
      if (typeof pageToken !== 'string' || pages.has(pageToken) || page === 99) fail('Firebase project inventory pagination could not be completed.');
      pages.add(pageToken);
    }
    const checked = now();
    const checkedAt = checked.toISOString();
    const start = new Date(Date.UTC(checked.getUTCFullYear(), checked.getUTCMonth(), 1));
    const end = new Date(Date.UTC(checked.getUTCFullYear(), checked.getUTCMonth() + 1, 1));
    for (let offset = 0; offset < projects.length; offset += 10) {
      await Promise.all(projects.slice(offset, offset + 10).map(async project => {
        try {
          const info = await call({
            url: `https://cloudbilling.googleapis.com/v1/projects/${encodeURIComponent(project.id)}/billingInfo`,
            method: 'GET'
          });
          if (!info || (info.billingEnabled !== undefined && typeof info.billingEnabled !== 'boolean') ||
              (info.billingEnabled === undefined && info.projectId !== project.id && info.name !== `projects/${project.id}/billingInfo`)) {
            fail('Google Cloud billing status response was invalid.');
          }
          project.plan = info.billingEnabled ? 'Blaze' : 'Spark';
        } catch (error) {
          if (!(error instanceof CostReportError)) throw error;
          project.plan = null;
          project.planError = error.message;
          console.warn(`[infrastructure-costs] Firebase plan for ${project.id}: ${error.message}`);
        }
      }));
    }
    let billingError = null;
    try {
      const configured = (env.INFRA_COST_GOOGLE_BILLING_EXPORTS || '').split(',').map(value => value.trim()).filter(Boolean);
      if (!configured.length) fail('Google Cloud billing export is not configured.');
      if (configured.length > 10 || new Set(configured).size !== configured.length) fail('Configure up to 10 distinct Google Cloud billing exports.');
      const exports = configured.map(value => {
        const match = value.match(/^([a-z][a-z0-9-]{4,28}[a-z0-9])\.([A-Za-z_][A-Za-z0-9_]{0,1023})\.(gcp_billing_export_v1_[A-Za-z0-9_]+)@([A-Za-z0-9-]+)$/);
        if (!match) fail('Google Cloud billing export configuration is invalid.');
        return { project: match[1], table: `${match[1]}.${match[2]}.${match[3]}`, location: match[4] };
      });
      if (new Set(exports.map(entry => entry.table)).size !== exports.length) fail('Configure each Google Cloud billing export only once.');
      const amounts = new Map(), accountTables = new Map(), groups = new Set();
      for (const entry of exports) {
        if (!projects.length) break;
        const data = await call({
          url: `https://bigquery.googleapis.com/bigquery/v2/projects/${entry.project}/queries`, method: 'POST',
          data: {
            query: `SELECT billing_account_id, project.id, currency,
              CAST(SUM(CAST(cost AS NUMERIC) + COALESCE((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c), 0)) AS STRING)
              FROM \`${entry.table}\` WHERE project.id IN UNNEST(@projects)
                AND usage_start_time >= TIMESTAMP(@start) AND usage_start_time < TIMESTAMP(@end)
              GROUP BY billing_account_id, project.id, currency`,
            useLegacySql: false, location: entry.location, timeoutMs: 20000,
            maximumBytesBilled: '1000000000', parameterMode: 'NAMED',
            queryParameters: [
              { name: 'projects', parameterType: { type: 'ARRAY', arrayType: { type: 'STRING' } },
                parameterValue: { arrayValues: projects.map(project => ({ value: project.id })) } },
              { name: 'start', parameterType: { type: 'STRING' }, parameterValue: { value: start.toISOString() } },
              { name: 'end', parameterType: { type: 'STRING' }, parameterValue: { value: end.toISOString() } }
            ]
          }
        });
        let result = data, nextPage;
        for (let attempt = 0; result?.jobComplete === false && attempt < 3; attempt++) {
          if (!data.jobReference?.jobId) fail('Google Cloud billing query returned no job reference.');
          result = await call({ url: `https://bigquery.googleapis.com/bigquery/v2/projects/${entry.project}/queries/${encodeURIComponent(data.jobReference.jobId)}`,
            method: 'GET', params: { location: entry.location, timeoutMs: 20000 } });
        }
        const seenPages = new Set();
        let rowCount = 0, expectedRows;
        for (let page = 0; page < 100; page++) {
          if (!result || result.jobComplete !== true || (result.rows !== undefined && !Array.isArray(result.rows)) ||
              (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))) {
            fail('Google Cloud billing query did not complete. Retry the refresh.');
          }
          if (result.totalRows !== undefined) {
            if (typeof result.totalRows !== 'string' || !/^\d+$/.test(result.totalRows) ||
                !Number.isSafeInteger(Number(result.totalRows)) ||
                (expectedRows !== undefined && expectedRows !== Number(result.totalRows))) {
              fail('Google Cloud billing query returned invalid pagination.');
            }
            expectedRows = Number(result.totalRows);
          }
          for (const row of result.rows || []) {
            rowCount++;
            const fields = Array.isArray(row?.f) ? row.f.map(field => field?.v) : null;
            if (!fields || fields.length !== 4 || typeof fields[0] !== 'string' || !fields[0] || !ids.has(fields[1]) ||
                !/^[A-Z]{3}$/.test(fields[2]) || billingUnits(fields[3]) === null) {
              fail('Google Cloud billing query returned invalid data.');
            }
            const [billingAccount, id, currency, amount] = fields;
            if (accountTables.has(billingAccount) && accountTables.get(billingAccount) !== entry.table) {
              fail('A billing account appears in multiple exports. Remove duplicate exports before refreshing.');
            }
            accountTables.set(billingAccount, entry.table);
            const group = JSON.stringify([entry.table, billingAccount, id, currency]);
            if (groups.has(group)) fail('Google Cloud billing results contained duplicate groups.');
            groups.add(group);
            const projectAmounts = amounts.get(id) || new Map();
            projectAmounts.set(currency, (projectAmounts.get(currency) || 0n) + billingUnits(amount));
            amounts.set(id, projectAmounts);
          }
          nextPage = result.pageToken;
          if (!nextPage) break;
          if (typeof nextPage !== 'string' || seenPages.has(nextPage) || page === 99 || !data.jobReference?.jobId) {
            fail('Google Cloud billing results pagination could not be completed.');
          }
          seenPages.add(nextPage);
          result = await call({ url: `https://bigquery.googleapis.com/bigquery/v2/projects/${entry.project}/queries/${encodeURIComponent(data.jobReference.jobId)}`,
            method: 'GET', params: { pageToken: nextPage, location: entry.location, timeoutMs: 20000 } });
        }
        if (expectedRows === undefined || rowCount !== expectedRows) fail('Google Cloud billing results were incomplete.');
      }
      for (const project of projects) {
        if (amounts.has(project.id)) project.costs = [...amounts.get(project.id)].map(([currency, amount]) => ({ currency, amount: formatAmount(amount) }));
      }
    } catch (error) {
      if (!(error instanceof CostReportError)) throw error;
      billingError = error.message;
      console.warn(`[infrastructure-costs] ${billingError}`);
    }
    return { checkedAt, periodStart: start.toISOString(), periodEnd: end.toISOString(), projects, billingError };
  };
}

module.exports = { createFirebaseCostProvider };
