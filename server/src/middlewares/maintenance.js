import { loadSystemConfig } from '../services/systemConfig.js';
import { resolveRequestUser } from './auth.js';
import { isAdmin } from './ownership.js';

/**
 * Paths that stay reachable while maintenance mode is on: the auth and admin
 * endpoints an administrator needs to sign in and switch it off again, and the
 * public policy constants the client loads at startup.
 */
export const ALWAYS_OPEN_PREFIXES = ['/auth/', '/admin/', '/policy'];

/**
 * Enforces SystemConfig.maintenanceMode. The flag was editable from the admin panel
 * but nothing read it, so flipping it did nothing. While it is on, every request
 * outside the auth and admin routers answers 503 unless the caller is an admin.
 * Reads the cached config (60 s) so it costs no database round trip per request.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export async function maintenanceGate(req, res, next) {
  try {
    const config = await loadSystemConfig();
    if (!config.maintenanceMode) return next();
    if (ALWAYS_OPEN_PREFIXES.some((prefix) => req.path.startsWith(prefix))) return next();

        const user = await resolveRequestUser(req);
    if (isAdmin(user)) return next();

    res.set('Retry-After', '600');
    return res.status(503).json({
      message: 'The platform is temporarily down for maintenance. Please try again shortly.',
      code: 'MAINTENANCE_MODE',
    });
  } catch (err) {
    return next(err);
  }
}
