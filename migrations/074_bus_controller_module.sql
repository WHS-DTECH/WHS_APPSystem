-- Promote the already embedded service; retain the separate Firebase project and all assignments.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM module_builder_projects p JOIN modules m ON m.module_key=p.slug
    WHERE p.slug='bus-controller-app' AND p.stage IN ('draft','development','staging','released')
      AND NOT p.listed_as_student_app AND p.active_operation IS NULL AND m.is_active
      AND rtrim(m.path, '/') IN ('https://whs-appsystem.onrender.com/bus-controller', '/bus-controller')
      AND NOT EXISTS (
        SELECT 1 FROM modules other WHERE other.module_key<>p.slug AND other.path LIKE '/%'
          AND (lower(rtrim(split_part(split_part(other.path,'?',1),'#',1),'/'))='/bus-controller'
            OR lower(rtrim(split_part(split_part(other.path,'?',1),'#',1),'/')) LIKE '/bus-controller/%'
            OR '/bus-controller' LIKE lower(rtrim(split_part(split_part(other.path,'?',1),'#',1),'/')) || '/%')
      )
  ) THEN
    UPDATE modules SET path='/bus-controller/', updated_at=NOW() WHERE module_key='bus-controller-app';
    UPDATE module_builder_projects SET mount_path='/bus-controller/', stage='released',
      deployment_type='embedded', revision=revision+1, updated_at=NOW() WHERE slug='bus-controller-app';
    UPDATE launchpad_links SET url='/bus-controller/'
    WHERE module_key='bus-controller-app'
      AND rtrim(url, '/') IN ('https://whs-appsystem.onrender.com/bus-controller', '/bus-controller');
  ELSE
    RAISE WARNING 'Bus Controller module was not promoted: review its project, active state and destination.';
  END IF;
END $$;
