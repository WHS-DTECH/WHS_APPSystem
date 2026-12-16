const { query } = require('./db');

// Development projects and transitioned student apps (ADMIN visibility only).
async function developmentProjects(user, dbQuery = query) {
  if (!user?.roles?.includes('ADMIN')) return [];
  const { rows } = await dbQuery(`WITH project_development AS (
    SELECT p.id, p.slug, p.name, p.description,
      CASE WHEN EXISTS (SELECT 1 FROM student_app_transitions t WHERE t.project_id=p.id) AND m.module_key IS NOT NULL
        THEN '/launchpad/apps/'||m.module_key ELSE e.config->>'appUrl' END AS app_url
    FROM module_builder_projects p JOIN module_builder_environments e ON e.project_id=p.id AND e.kind='development'
    LEFT JOIN modules m ON m.module_key=p.slug
    WHERE p.stage IN ('draft','development','staging') AND NOT p.listed_as_student_app
      AND (NOT EXISTS (SELECT 1 FROM modules registered WHERE registered.module_key=p.slug
        AND (registered.path LIKE '/%' OR registered.module_key='whs-assessment-manager'))
        OR EXISTS (SELECT 1 FROM student_app_transitions t WHERE t.project_id=p.id))
  )
  SELECT * FROM project_development
  UNION ALL
  SELECT s.id, COALESCE(m.module_key,'student-app-'||s.slug) AS slug, s.name, s.description,
    CASE WHEN m.module_key IS NOT NULL THEN '/launchpad/apps/'||m.module_key ELSE '/student-apps/'||s.slug END AS app_url
  FROM student_apps s
  LEFT JOIN LATERAL (SELECT module_key FROM modules
    WHERE module_key=s.hub_key OR module_key='student-app-'||s.slug ORDER BY module_key LIMIT 1) m ON true
  WHERE s.moved_to_development_at IS NOT NULL
    AND s.hosted_module_released_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM project_development p WHERE p.slug=s.slug)
    AND NOT EXISTS (SELECT 1 FROM module_builder_projects p WHERE p.slug=s.slug AND p.stage IN ('released','archived'))
  ORDER BY name`);
  return rows;
}

module.exports = { developmentProjects };
