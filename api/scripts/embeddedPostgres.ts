/**
 * Runs the PostgreSQL that ships inside the `embedded-postgres` dev dependency, for
 * the tests and for local development on a machine without Docker. Never used in
 * production.
 *
 * The server is driven through pg_ctl, not by running postgres directly: PostgreSQL
 * refuses to run under an administrator account, and on Windows pg_ctl drops those
 * privileges before launching it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { arch, platform } from 'node:os';
import path from 'node:path';

interface Binaries {
  pg_ctl: string;
  initdb: string;
}

async function loadBinaries(): Promise<Binaries> {
  const os = platform() === 'win32' ? 'windows' : platform();
  const name = `@embedded-postgres/${os}-${arch()}`;
  try {
    return (await import(name)) as Binaries;
  } catch {
    throw new Error(`No embedded PostgreSQL for this machine (${name}). Point DATABASE_URL at a running server.`);
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Runs a command to completion. Output is discarded: pg_ctl's child keeps pipes open. */
function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(command)} ${args[0] ?? ''} exited with code ${code}`));
    });
  });
}

export interface EmbeddedPostgres {
  /** Connection URL of the given database on this server. */
  url: (database: string) => string;
  /** True when the server was already running and was left as it was. */
  reused: boolean;
  stop: () => Promise<void>;
  /** For exit handlers, which cannot wait for a promise. */
  stopSync: () => void;
}

/**
 * Starts a server on the data directory, creating the cluster on first use. If one is
 * already running there it is reused.
 *
 * Trust authentication is acceptable only because the server listens on loopback.
 */
export async function startEmbeddedPostgres(options: { dataDir: string; port: number }): Promise<EmbeddedPostgres> {
  const { dataDir, port } = options;
  const { pg_ctl, initdb } = await loadBinaries();
  const user = 'auction';
  const logFile = path.join(dataDir, 'server.log');

  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    await run(initdb, ['-D', dataDir, '-U', user, '--auth=trust', '-E', 'UTF8']);
  }
  const running = spawnSync(pg_ctl, ['status', '-D', dataDir], { stdio: 'ignore', windowsHide: true }).status === 0;
  if (!running) {
    try {
      await run(pg_ctl, [
        'start',
        '-D',
        dataDir,
        '-l',
        logFile,
        '-w',
        '-o',
        `-p ${port} -c listen_addresses=127.0.0.1`,
      ]);
    } catch (error) {
      const log = await readFile(logFile, 'utf8').catch(() => '(no server log)');
      throw new Error(`Could not start PostgreSQL: ${String(error)}\n${log.slice(-2000)}`, { cause: error });
    }
  }

  const stopArgs = ['stop', '-D', dataDir, '-m', 'fast', '-w'];
  return {
    url: (database) => `postgres://${user}@127.0.0.1:${port}/${database}`,
    reused: running,
    stop: () => run(pg_ctl, stopArgs).catch(() => {}),
    stopSync: () => void spawnSync(pg_ctl, stopArgs, { stdio: 'ignore', windowsHide: true }),
  };
}
