function createWriteAccess(pool, resolveEffectiveRoleForEmail) {
  function requireSignedIn(req, res, next) {
    if (!req.user || !req.authUserEmail) {
      return res.status(401).json({ success: false, error: 'Sign in required.' });
    }
    if (req.user.is_active === false) {
      return res.status(403).json({ success: false, error: 'An active account is required.' });
    }
    return next();
  }

  function requireStaff(req, res, next) {
    return requireSignedIn(req, res, () => {
      const globalRoles = Array.isArray(req.user.roles) ? req.user.roles : [];
      const foodRoles = Array.isArray(req.foodRoomRoles) ? req.foodRoomRoles : [];
      if (req.foodRoomAdmin || globalRoles.some(role => ['Teacher', 'Staff'].includes(role)) ||
          foodRoles.some(role => ['teacher', 'technician'].includes(role))) return next();
      return res.status(403).json({ success: false, error: 'Food Room staff access required.' });
    });
  }

  function requireStaffPermission(permission) {
    if (!['booking', 'inventory', 'add_recipes'].includes(permission)) {
      throw new Error(`Unknown Food Room permission: ${permission}`);
    }
    return (req, res, next) => requireStaff(req, res, async () => {
      try {
        if (req.foodRoomAdmin) return next();
        const { role } = await resolveEffectiveRoleForEmail(req.authUserEmail);
        if (!['teacher', 'technician'].includes(role)) {
          return res.status(403).json({ success: false, error: 'Food Room staff access required.' });
        }
        const result = await pool.query(
          `SELECT ${permission} AS allowed FROM role_permissions WHERE lower(trim(role_name)) = $1 LIMIT 1`,
          [role]
        );
        if (!result.rows[0] || !result.rows[0].allowed) {
          return res.status(403).json({ success: false, error: 'Food Room permission required.' });
        }
        return next();
      } catch (error) {
        return next(error);
      }
    });
  }

  function guardMutations(guard) {
    return (req, res, next) => (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? guard(req, res, next) : next()
    );
  }

  return { requireSignedIn, requireStaff, requireStaffPermission, guardMutations };
}

module.exports = { createWriteAccess };
