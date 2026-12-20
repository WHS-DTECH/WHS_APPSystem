ALTER TABLE guidance_recovery_audit DROP CONSTRAINT guidance_recovery_audit_action_check;
ALTER TABLE guidance_recovery_audit ADD CONSTRAINT guidance_recovery_audit_action_check
  CHECK (action IN ('pause', 'resume', 'backup', 'test', 'restore', 'cleanup'));
