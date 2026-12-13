ALTER TABLE modules ADD COLUMN navigation_category text NOT NULL DEFAULT 'module'
  CHECK (navigation_category IN ('module', 'project'));

UPDATE modules SET navigation_category='project'
WHERE module_key IN ('international-app', 'bus-controller-app');
