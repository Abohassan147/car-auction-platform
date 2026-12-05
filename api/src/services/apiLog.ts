/**
 * A record of calls to outside services (the vehicle registry, email, SMS), for the
 * administrators' log. It says which service, whether it worked and how it failed;
 * never what was sent, so no plate, address or message text ends up here.
 */
import { lt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { apiLogs } from '../db/schema.ts';
import type { PlateRegistry } from './plateRegistry.ts';

export const API_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface ApiCall {
  service: string;
  ok: boolean;
  responseCode?: number;
  errorMessage?: string;
  metadata?: Record<string, unknown>;
}

/** Writes one entry. A log that cannot be written never fails the work it describes. */
export async function recordApiCall(db: Db, call: ApiCall): Promise<void> {
  try {
    await db.insert(apiLogs).values({
      service: call.service,
      status: call.ok ? 'success' : 'error',
      responseCode: call.responseCode ?? null,
      errorMessage: call.errorMessage?.slice(0, 500) ?? null,
      metadata: call.metadata ?? {},
    });
  } catch {
    // Deliberately ignored.
  }
}

/** The registry, with every lookup that reached it written to the log. */
export function withApiLog(plates: PlateRegistry, db: Db): PlateRegistry {
  return {
    async verify(plate) {
      const result = await plates.verify(plate);
      // A malformed plate is refused before the registry is asked; that is not a call.
      if (result.found || result.reason !== 'invalid_format') {
        const failed = !result.found && result.reason === 'upstream_error';
        await recordApiCall(db, {
          service: 'vehicle-registry',
          ok: !failed,
          responseCode: failed ? 503 : 200,
          errorMessage: failed ? result.error : undefined,
          metadata: { found: result.found },
        });
      }
      return result;
    },
  };
}

export async function deleteOldApiLogs(db: Db, now: Date = new Date()): Promise<void> {
  await db.delete(apiLogs).where(lt(apiLogs.createdAt, new Date(now.getTime() - API_LOG_RETENTION_MS)));
}
