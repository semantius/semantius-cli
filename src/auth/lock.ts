/**
 * One command at a time renews a session: two that spend the same refresh
 * token can cost the user the login.
 *
 * The lock belongs to the process, not to a file. SQLite (part of Bun) takes
 * an operating-system lock on an empty database, and the system drops it when
 * the process ends, however it ends. cli-auth's own fileLock is a file whose
 * existence is the lock: a command killed in the middle of a renewal (Ctrl+C,
 * a closed terminal, an agent's tool timeout) never deleted it, and every
 * later command waited for it forever, through new logins and reboots alike.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../config.js';
import { describeDuration } from './reach.js';

const RETRY_MS = 25;

/** Longer than a renewal may take (60 s by default, see tokenLoggingFetch). */
const DEFAULT_WAIT_MS = 90_000;
let _waitMs = DEFAULT_WAIT_MS;

/** Test seam: shorten the wait. Pass nothing to reset. */
export function setLockWaitForTests(ms: number = DEFAULT_WAIT_MS): void {
  _waitMs = ms;
}

/**
 * Take the lock at `path` and resolve to its release. Rejects only when a
 * running process still holds it after the wait. A file system that cannot
 * lock does not stop the renewal: two commands renewing at the same moment is
 * a rare risk there, a CLI that cannot renew at all is a certain failure.
 */
export async function acquireLock(path: string): Promise<() => Promise<void>> {
  const unlocked = (error: unknown) => {
    debug(`Renewing without a lock (${path}): ${(error as Error).message}`);
    return async () => {};
  };

  let db: import('bun:sqlite').Database;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const { Database } = await import('bun:sqlite');
    db = new Database(path, { create: true });
  } catch (error) {
    return unlocked(error);
  }

  const deadline = Date.now() + _waitMs;
  for (;;) {
    try {
      db.run('BEGIN EXCLUSIVE');
      // Nothing is ever written: closing ends the transaction and the lock.
      return async () => db.close();
    } catch (error) {
      if (!(error as { code?: string }).code?.startsWith('SQLITE_BUSY')) {
        db.close();
        return unlocked(error);
      }
      if (Date.now() >= deadline) {
        db.close();
        throw new Error(
          `another semantius command is still renewing it after ${describeDuration(_waitMs)}`,
        );
      }
    }
    await Bun.sleep(RETRY_MS);
  }
}
