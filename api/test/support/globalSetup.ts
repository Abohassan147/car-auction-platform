/**
 * Starts a real PostgreSQL for the test run and applies the migrations.
 *
 * Set TEST_DATABASE_URL to use an existing server instead (CI does this with a
 * postgres service container). Otherwise a private cluster is created from the
 * binaries in the embedded-postgres package, with its data in the OS temp directory,
 * and removed when the run ends.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';
import { freePort, startEmbeddedPostgres } from '../../scripts/embeddedPostgres.ts';
import { runMigrations } from '../../src/db/migrate.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    await runMigrations(external);
    project.provide('databaseUrl', external);
    return async () => {};
  }

  // A random port and a throwaway directory, for the length of one test run.
  const dataDir = await mkdtemp(path.join(tmpdir(), 'auction-pg-'));
  const removeData = () => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const server = await startEmbeddedPostgres({ dataDir, port: await freePort() }).catch(async (error: unknown) => {
    await removeData();
    throw error;
  });
  const stop = async () => {
    await server.stop();
    await removeData();
  };

  try {
    const admin = postgres(server.url('postgres'), { max: 1, onnotice: () => {} });
    await admin.unsafe('create database auction_test');
    await admin.end();

    const url = server.url('auction_test');
    await runMigrations(url);
    project.provide('databaseUrl', url);
  } catch (error) {
    await stop();
    throw error;
  }

  return stop;
}
