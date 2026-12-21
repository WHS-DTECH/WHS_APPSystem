// The original checklist was for DTECH-HUB. These controls describe WHS_APPSystem.
const groups = [
  ['Authentication and Account Security', [
    ['AUTH-01', 'Authentication required for protected application pages'],
    ['AUTH-02', 'Google login restricted to school-domain users'],
    ['AUTH-03', 'School-domain restriction enforced server-side'],
    ['AUTH-04', 'Protected APIs require authentication'],
    ['AUTH-05', 'Protected files require appropriate authentication'],
    ['AUTH-06', 'Privileged accounts protected by 2FA'],
    ['AUTH-07', 'Session expiry and token security'],
    ['AUTH-08', 'Access removed when school accounts are deactivated'],
    ['AUTH-09', 'Unauthorised account creation prevented']
  ]],
  ['Authorisation and Permissions', [
    ['PERM-01', 'Server-side role enforcement'],
    ['PERM-02', 'Student and teacher permissions separated'],
    ['PERM-03', 'Administrator functions restricted'],
    ['PERM-04', "Students cannot access other students' private records"],
    ['PERM-05', 'Students cannot modify teaching resources without authorisation'],
    ['PERM-06', 'Unauthorised privilege escalation prevented'],
    ['PERM-07', 'API endpoints enforce resource-level permissions'],
    ['PERM-08', 'File uploads and downloads enforce permissions']
  ]],
  ['Infrastructure Security', [
    ['INFRA-01', 'GitHub account protected by 2FA'],
    ['INFRA-02', 'Render account protected by 2FA'],
    ['INFRA-03', 'Google credential-management accounts protected by 2FA'],
    ['INFRA-04', 'Web service boundaries documented'],
    ['INFRA-05', 'Application database boundaries documented'],
    ['INFRA-06', 'Database credentials separated where appropriate'],
    ['INFRA-07', 'Application secrets separated where appropriate'],
    ['INFRA-08', 'HTTPS enforced'],
    ['INFRA-09', 'Database access appropriately restricted'],
    ['INFRA-10', 'Production debugging and sensitive error messages disabled']
  ]],
  ['Google API and External Integrations', [
    ['API-01', 'Google OAuth scopes reviewed', 'termly'],
    ['API-02', 'Service account permissions reviewed', 'termly'],
    ['API-03', 'Google IAM roles reviewed', 'termly'],
    ['API-04', 'Google Drive permissions limited to operational requirements', 'termly'],
    ['API-05', 'Existing OAuth grants reviewed', 'termly'],
    ['API-06', 'Unnecessary API permissions removed', 'termly'],
    ['API-07', 'Cross-application access restricted'],
    ['API-08', 'API credentials stored securely server-side'],
    ['API-09', 'Credentials absent from source code and accessible history'],
    ['API-10', 'MCP connector permissions reviewed', 'termly']
  ]],
  ['Application Vulnerabilities', [
    ['VULN-01', 'Application source code security review'],
    ['VULN-02', 'Direct dependency vulnerability review', 'monthly'],
    ['VULN-03', 'Transitive dependency vulnerability review', 'monthly'],
    ['VULN-04', 'SQL and other injection protection'],
    ['VULN-05', 'Cross-site scripting protection'],
    ['VULN-06', 'Cross-site request forgery protection where applicable'],
    ['VULN-07', 'Input validation'],
    ['VULN-08', 'File upload security'],
    ['VULN-09', 'Path traversal protection'],
    ['VULN-10', 'Rate limiting and abuse prevention'],
    ['VULN-11', 'Security headers and browser policies'],
    ['VULN-12', 'Sensitive information excluded from logs'],
    ['VULN-13', 'Remediation and regression testing']
  ]],
  ['Privacy and Data Minimisation', [
    ['PRIV-01', 'Unnecessary attendance information excluded'],
    ['PRIV-02', 'Unnecessary official grades excluded'],
    ['PRIV-03', 'Unnecessary counsellor and pastoral information excluded'],
    ['PRIV-04', 'Unnecessary medical and sensitive student information excluded'],
    ['PRIV-05', 'Student personal information limited to operational requirements'],
    ['PRIV-06', 'Student work access appropriately restricted'],
    ['PRIV-07', 'Historical data retention reviewed'],
    ['PRIV-08', 'Unnecessary historical backups securely disposed of where permitted'],
    ['PRIV-09', 'Student account and data lifecycle reviewed'],
    ['PRIV-10', 'Privacy breach response procedure established']
  ]],
  ['Disaster Recovery', [
    ['DR-01', 'Application source code retained in GitHub'],
    ['DR-02', 'Independent local source code copies'],
    ['DR-03', 'OneDrive source code copy'],
    ['DR-04', 'Application configuration recoverable'],
    ['DR-05', 'Teaching resources independently stored'],
    ['DR-06', 'Unit content independently stored'],
    ['DR-07', 'Lesson content independently stored'],
    ['DR-08', 'Assessment evidence storage and ownership identified'],
    ['DR-09', 'Continued access to required assessment evidence'],
    ['DR-10', 'Licence Kit answers recovery, if applicable'],
    ['DR-11', 'Licence Kit certificate recovery, if applicable'],
    ['DR-12', 'Irreplaceable database records identified'],
    ['DR-13', 'Essential database recovery arrangements established', 'termly'],
    ['DR-14', 'Application restoration procedure documented'],
    ['DR-15', 'Recovery procedures tested']
  ]],
  ['Security Maintenance', [
    ['MAINT-01', 'Dependency vulnerability review', 'monthly'],
    ['MAINT-02', 'User access review', 'termly'],
    ['MAINT-03', 'Privileged account review', 'termly'],
    ['MAINT-04', 'Google API permission review', 'termly or after changes'],
    ['MAINT-05', 'Essential recovery arrangements verification', 'termly'],
    ['MAINT-06', 'Security review of new functionality', 'before deployment'],
    ['MAINT-07', 'Significant vulnerability advisory response', 'as required'],
    ['MAINT-08', 'Overall security and privacy review', 'annually']
  ]]
];

const controls = groups.flatMap(([category, entries]) =>
  entries.map(([id, title, frequency = '']) => ({ id, category, title, frequency })));

module.exports = { controls };
