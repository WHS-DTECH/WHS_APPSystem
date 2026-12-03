const crypto = require('crypto');
const express = require('express');
const { BuilderError } = require('./moduleBuilderProviders');

const checks = {
  integration: 'The web service code is integrated and deployed in WHS_APPSystem at this path.',
  database: 'The app retains its separate database; no databases were merged.',
  backup: 'The database target, backup, restore and any app-specific migrations have been checked.',
  access: 'Sign-in, existing assignments, privacy and intended production access have been tested.',
  testing: 'The deployed app and its essential workflows have passed acceptance testing.',
  rollbackReady: 'The previous service and the rollback plan are available and have been checked.'
};

function releaseInput(body) {
  if (!Object.keys(checks).every(key => body[key] === 'yes')) {
    throw new BuilderError('Complete every production readiness confirmation before review.');
  }
  const commit = typeof body.commit === 'string' ? body.commit.trim() : '';
  const rollback = typeof body.rollback === 'string' ? body.rollback.trim() : '';
  if (!/^[a-f0-9]{40}$/i.test(commit)) throw new BuilderError('Enter the full 40-character WHS_APPSystem integration commit.');
  if (rollback.length < 20 || rollback.length > 1000 || /[\x00-\x1f\x7f]/.test(rollback) ||
      /postgres(?:ql)?:\/\/|-----BEGIN .*PRIVATE KEY|github_pat_|gh[pousr]_/i.test(rollback)) {
    throw new BuilderError('Describe the rollback plan in 20–1000 characters, without secrets.');
  }
  return { commit: commit.toLowerCase(), rollback, checks: Object.keys(checks) };
}

function targetPath(project) {
  const path = project.mount_path;
  if (typeof path !== 'string' || !/^\/[a-z][a-z0-9-]{2,79}\/$/.test(path)) {
    throw new BuilderError('The recorded mount path is not a supported single-segment app path. Review the integration manually.', 409);
  }
  return path;
}

function conflicts(path, modules, slug) {
  const target = path.toLowerCase().replace(/\/+$/, '');
  return modules.filter(module => {
    if (module.module_key === slug || !module.path?.startsWith('/') || module.path.startsWith('//')) return false;
    const other = module.path.toLowerCase().split(/[?#]/)[0].replace(/\/+$/, '');
    return other && (target === other || target.startsWith(other + '/') || other.startsWith(target + '/'));
  });
}

function createProductionIntegrationRouter({ dbQuery, load, ensureIdle }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.user.is_active === false) {
      return res.status(403).render('error', { title: 'Access denied', message: 'An active administrator account is required.' });
    }
    next();
  });
  const wrap = handler => async (req, res, next) => {
    try { await handler(req, res); } catch (error) {
      if (!(error instanceof BuilderError)) return next(error);
      console.warn('[production-integration]', error.message);
      res.status(error.status).render('error', { title: 'Production integration not completed', message: error.message });
    }
  };
  async function snapshot(id) {
    const { project, environments } = await load(id);
    await ensureIdle(project.id);
    if (project.stage === 'archived' || project.listed_as_student_app ||
        ['core', 'kamar-uploader', 'module-builder'].includes(project.slug)) {
      throw new BuilderError('Archived projects and student-app handovers require separate review; this builder will not change them.', 409);
    }
    const path = targetPath(project);
    const modules = (await dbQuery('SELECT id,module_key,display_name,path,is_active,updated_at::text AS updated_at FROM modules ORDER BY module_key')).rows;
    if (conflicts(path, modules, project.slug).length) throw new BuilderError('Another module uses or overlaps this mount path. Resolve the conflict before cutover.', 409);
    const existing = modules.find(module => module.module_key === project.slug) || null;
    if (existing && !existing.is_active) throw new BuilderError('The existing module is inactive. Review its access in App Module Management before cutover.', 409);
    const development = environments.find(item => item.kind === 'development');
    const developmentUrl = development?.config?.appUrl || '';
    if (existing && existing.path !== path &&
        (!developmentUrl || existing.path.replace(/\/+$/, '') !== developmentUrl.replace(/\/+$/, ''))) {
      throw new BuilderError('The existing module has a different destination, not the recorded development service. Review it manually; it will not be overwritten.', 409);
    }
    const assignments = (await dbQuery(`SELECT DISTINCT u.id::text, u.display_name, u.email
      FROM users u WHERE u.is_active=true AND (
        EXISTS (SELECT 1 FROM user_hub_roles a JOIN hub_roles r ON r.id=a.hub_role_id
          JOIN hub_role_permissions rp ON rp.hub_role_id=r.id
          JOIN hub_permissions hp ON hp.id=rp.hub_permission_id AND hp.hub_key=r.hub_key
          WHERE a.user_id=u.id AND a.area_key IS NULL AND r.hub_key=$1 AND hp.permission_key='home.view')
        OR EXISTS (SELECT 1 FROM teacher_module_assignments t JOIN modules m ON m.id=t.module_id
          WHERE t.user_id=u.id AND m.module_key=$1))
      ORDER BY u.display_name,u.email,u.id::text`, [project.slug])).rows;
    return { project: { id: project.id, slug: project.slug, name: project.name, description: project.description,
      revision: project.revision, stage: project.stage, repository: project.repository, branch: project.branch },
    path, existing, assignments, developmentUrl };
  }
  const fingerprint = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  router.get('/', wrap(async (req, res) => {
    const projects = (await dbQuery(`SELECT id,slug,name,stage,mount_path FROM module_builder_projects
      WHERE stage<>'archived' AND NOT listed_as_student_app ORDER BY name`)).rows;
    res.render('module-builder/production-index', { title: 'Production Integration Builder', projects });
  }));
  router.get('/:id', wrap(async (req, res) => {
    const plan = await snapshot(req.params.id);
    const completed = req.session.productionIntegrationCompleted === plan.project.id;
    delete req.session.productionIntegrationCompleted;
    res.render('module-builder/production', { title: 'Production integration', plan, checks, completed });
  }));
  router.post('/:id/review', wrap(async (req, res) => {
    const input = releaseInput(req.body);
    const plan = await snapshot(req.params.id);
    const approval = fingerprint({ plan, input });
    req.session.productionIntegrationReview = { projectId: plan.project.id, slug: plan.project.slug,
      input, approval, actor: req.user.id, expiresAt: Date.now() + 30 * 60 * 1000 };
    res.render('module-builder/production-review', { title: 'Review production cutover', plan, input, checks, approval });
  }));
  router.post('/:id/confirm', wrap(async (req, res) => {
    const pending = req.session.productionIntegrationReview;
    if (!pending || pending.expiresAt < Date.now() || pending.actor !== req.user.id ||
        pending.projectId !== req.params.id || req.body.approval !== pending.approval ||
        req.body.confirm !== pending.slug || req.body.consent !== 'yes') {
      throw new BuilderError('Review the cutover again and confirm the project key and access consequences.', 409);
    }
    const plan = await snapshot(req.params.id);
    if (fingerprint({ plan, input: pending.input }) !== pending.approval) {
      throw new BuilderError('The project, module or assignments changed. Review the cutover again.', 409);
    }
    const existing = plan.existing;
    const result = await dbQuery(`WITH locked AS MATERIALIZED (
      SELECT * FROM module_builder_projects WHERE id=$1 AND revision=$2 AND active_operation IS NULL
        AND stage<>'archived' AND NOT listed_as_student_app FOR UPDATE
    ), updated AS (
      UPDATE modules m SET path=$3,updated_at=NOW() FROM locked
      WHERE $4<>'' AND m.module_key=locked.slug AND m.id::text=$4 AND m.path=$5
        AND m.is_active=true AND m.updated_at=$6::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM modules other WHERE other.module_key<>locked.slug AND other.path LIKE '/%'
            AND (lower(rtrim(split_part(split_part(other.path,'?',1),'#',1),'/'))=lower(rtrim($3,'/'))
              OR lower(rtrim(split_part(split_part(other.path,'?',1),'#',1),'/')) LIKE lower(rtrim($3,'/')) || '/%'
              OR lower(rtrim($3,'/')) LIKE lower(rtrim(split_part(split_part(other.path,'?',1),'#',1),'/')) || '/%')
        )
      RETURNING m.id
    ), inserted AS (
      INSERT INTO modules(module_key,display_name,description,path,is_active)
      SELECT slug,name,description,$3,true FROM locked
      WHERE $4='' AND NOT EXISTS (
        SELECT 1 FROM modules m WHERE m.module_key<>locked.slug AND m.path LIKE '/%'
          AND (lower(rtrim(split_part(split_part(m.path,'?',1),'#',1),'/'))=lower(rtrim($3,'/'))
            OR lower(rtrim(split_part(split_part(m.path,'?',1),'#',1),'/')) LIKE lower(rtrim($3,'/')) || '/%'
            OR lower(rtrim($3,'/')) LIKE lower(rtrim(split_part(split_part(m.path,'?',1),'#',1),'/')) || '/%')
      )
      ON CONFLICT (module_key) DO NOTHING
      RETURNING id
    ), released AS (
      UPDATE module_builder_projects SET stage='released',deployment_type='embedded',revision=revision+1,
        updated_by=$7,updated_at=NOW() WHERE id IN (SELECT id FROM locked)
        AND (EXISTS (SELECT 1 FROM updated) OR EXISTS (SELECT 1 FROM inserted)) RETURNING id
    ), audit AS (
      INSERT INTO module_builder_operations(project_id,kind,status,actor_id,request_summary,result_summary,message,completed_at)
      SELECT id,'production-cutover','succeeded',$7,$8::jsonb,$9::jsonb,
        'Module destination and project stage updated after administrator review. Integration and database checks are administrator attestations.',NOW()
      FROM released RETURNING id
    ) SELECT id FROM audit`,
    [plan.project.id, plan.project.revision, plan.path, existing?.id || '', existing?.path || '',
      existing?.updated_at || null, req.user.id, JSON.stringify({ projectKey: plan.project.slug, input: pending.input }),
      JSON.stringify({ path: plan.path, previousPath: existing?.path || null })]);
    if (!result.rows.length) throw new BuilderError('The project, module or destination changed during cutover. No cutover was completed; review again.', 409);
    delete req.session.productionIntegrationReview;
    req.session.productionIntegrationCompleted = plan.project.id;
    res.redirect(`/module-builder/production/${plan.project.id}`);
  }));
  return router;
}

module.exports = { createProductionIntegrationRouter, releaseInput, targetPath, conflicts, checks };
