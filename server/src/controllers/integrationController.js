import { verifyPlate } from '../services/plateLookup.js';

/**
 * POST /integration/plate/verify
 * Body: { plateNumber }
 * Returns: { found, normalizedPlate, reason?, governmentMeta?, error? }
 * Rate-limited (10/min per IP). Cached 24h per plate.
 *
 * Status mapping: a plate that is genuinely absent from the government dataset is a
 * successful verification with found:false (200), NOT a 404 — an HTTP 404 from this
 * endpoint means the route itself is missing. Invalid input is 400 and an unreachable
 * government service is 503, so the client can tell these cases apart.
 */
export async function postVerifyPlate(req, res) {
  const plateNumber = req.body?.plateNumber ?? '';
  const out = await verifyPlate(plateNumber);
  if (out.found) {
    return res.json({
      found: true,
      normalizedPlate: out.normalizedPlate,
      governmentMeta: out.governmentMeta,
    });
  }
  const body = {
    found: false,
    normalizedPlate: out.normalizedPlate,
    reason: out.reason || 'not_found',
    error: out.error || 'Plate number not found in government database',
  };
  if (out.reason === 'invalid_format') return res.status(400).json(body);
  if (out.reason === 'upstream_error') return res.status(503).json(body);
  return res.json(body);
}
