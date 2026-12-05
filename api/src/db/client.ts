import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.ts';

export type Db = PostgresJsDatabase<typeof schema>;
/** The handle a `db.transaction` callback receives. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Either a pooled handle or an open transaction. */
export type DbOrTx = Db | Tx;

export interface Database {
  db: Db;
  /** The driver itself, for what the query builder does not cover: LISTEN and NOTIFY. */
  client: postgres.Sql;
  close: () => Promise<void>;
}

export function connectDatabase(url: string, options: { max?: number } = {}): Database {
  const client = postgres(url, {
    max: options.max ?? 10,
    // Notices (e.g. "relation already exists, skipping") are noise in the logs.
    onnotice: () => {},
  });
  return {
    db: drizzle(client, { schema }),
    client,
    close: () => client.end({ timeout: 5 }),
  };
}
