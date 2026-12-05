import type { Env } from '../config/env.ts';
import type { Db } from '../db/client.ts';
import type { MediaResolver } from '../services/media.ts';
import type { UploadsContext } from './media/uploads.ts';
import type { PaymentProvider } from '../services/payments.ts';
import type { PlateRegistry } from '../services/plateRegistry.ts';

/** What the listing, auction and bidding routes need from the application. */
export interface MarketContext {
  db: Db;
  env: Env;
  plates: PlateRegistry;
  media: MediaResolver;
  /** Uploaded files: where they are kept and who may attach them. */
  uploads: UploadsContext;
  /** Null when the marketplace runs without a payment provider. */
  payments: PaymentProvider | null;
}
