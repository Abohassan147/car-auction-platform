/**
 * Timed work that runs inside the API process: opening and closing auctions, settling
 * deals and fees, and clearing out expired data.
 *
 * Every task is safe to run on several instances at once (auctions and deals are
 * closed under a row lock, a fee is collected under its own, the cleanups are plain
 * deletes), so no leader election is needed.
 *
 * Auctions open and close on time without a job queue: after each run the lifecycle
 * task asks the database when the next auction is due and sleeps until exactly then,
 * and never longer than a second, so a deadline that appears or moves in the meantime
 * (a new auction, a bid that extends one) is picked up on the following run.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.ts';
import { closeDueAuctions, msUntilNextDeadline, promoteDueAuctions } from '../modules/auctions/lifecycle.ts';
import { deleteStaleCodes } from '../modules/auth/codes.ts';
import { deleteLapsedAccounts } from '../modules/auth/service.ts';
import { deleteExpiredSessions } from '../modules/auth/sessions.ts';
import { deleteExpiredThrottles } from '../modules/auth/throttle.ts';
import { deleteUnattachedUploads, type UploadsContext } from '../modules/media/uploads.ts';
import { runDealDeadlines } from '../modules/money/deals.ts';
import { collectDueFees } from '../modules/money/fees.ts';
import { releaseFinishedHolds } from '../modules/money/holds.ts';
import { renewSubscriptions } from '../modules/money/subscriptions.ts';
import { runRiskScan } from '../modules/risk/engine.ts';
import {
  deleteOldNotifications,
  queueFromOutbox,
  sendDueNotifications,
  type NotifierDeps,
} from '../modules/notifications/queue.ts';
import { runRetention } from '../modules/retention/job.ts';
import { deletePublishedEvents } from '../realtime/outboxPublisher.ts';
import { deleteOldApiLogs } from '../services/apiLog.ts';
import type { PaymentProvider } from '../services/payments.ts';

export interface Task {
  name: string;
  /** The pause between the end of one run and the start of the next. */
  everyMs: number;
  /**
   * When given, asked after each run how soon the next one is needed, in milliseconds.
   * The answer can only shorten the pause, never lengthen it.
   */
  nextDueInMs?: () => Promise<number | null>;
  run: (log: FastifyBaseLogger) => Promise<unknown>;
}

/** A timer that fires a hair early would find nothing due yet; never spin faster than this. */
const MIN_PAUSE_MS = 5;

/** The pause before the next run, given how soon something is due. */
export function pauseBeforeNextRun(everyMs: number, dueInMs: number | null): number {
  if (dueInMs === null) return everyMs;
  return Math.min(everyMs, Math.max(MIN_PAUSE_MS, Math.ceil(dueInMs)));
}

export function defaultTasks(
  db: Db,
  payments: PaymentProvider | null = null,
  uploads?: UploadsContext,
  notifier?: NotifierDeps
): Task[] {
  return [
    {
      name: 'auction-lifecycle',
      everyMs: 1_000,
      nextDueInMs: () => msUntilNextDeadline(db),
      run: async () => {
        await promoteDueAuctions(db);
        await closeDueAuctions(db);
      },
    },
    {
      // Looks at auctions that gained bids or closed since it last ran.
      name: 'risk-scan',
      everyMs: 5_000,
      run: () => runRiskScan(db),
    },
    {
      // Deal deadlines, then the money that follows from how deals ended: fees are
      // collected and deposits nobody needs any more are let go.
      name: 'settlement',
      everyMs: 10_000,
      run: async () => {
        await runDealDeadlines(db);
        await renewSubscriptions(db);
        await collectDueFees(db, payments);
        await releaseFinishedHolds(db, payments);
      },
    },
    {
      // Emails and texts about what the events above announced.
      name: 'notifications',
      everyMs: 5_000,
      run: async () => {
        await queueFromOutbox(db);
        if (notifier) await sendDueNotifications(notifier);
      },
    },
    {
      name: 'retention',
      everyMs: 24 * 60 * 60_000,
      run: (log) => runRetention(db, uploads?.storage ?? null, log),
    },
    {
      name: 'cleanup',
      everyMs: 10 * 60_000,
      run: async () => {
        await deleteLapsedAccounts(db);
        await deleteExpiredSessions(db);
        await deleteStaleCodes(db);
        await deleteExpiredThrottles(db);
        await deletePublishedEvents(db);
        await deleteOldApiLogs(db);
        await deleteOldNotifications(db);
        if (uploads) {
          await deleteUnattachedUploads(uploads);
        }
      },
    },
  ];
}

/**
 * Starts the tasks. Each runs at once and then again after its pause; runs of one task
 * never overlap, and a failing run is logged and tried again after the pause.
 * @returns a function that stops the timers and waits for runs in flight.
 */
export function startScheduler(tasks: Task[], log: FastifyBaseLogger): () => Promise<void> {
  let stopped = false;
  const timers = new Map<Task, NodeJS.Timeout>();
  const inFlight = new Set<Promise<void>>();

  function start(task: Task): void {
    const cycle: Promise<void> = (async () => {
      let pause = task.everyMs;
      try {
        await task.run(log);
        if (task.nextDueInMs) pause = pauseBeforeNextRun(task.everyMs, await task.nextDueInMs());
      } catch (error) {
        log.error({ err: error, task: task.name }, 'scheduled task failed');
      }
      if (!stopped)
        timers.set(
          task,
          setTimeout(() => start(task), pause)
        );
    })().finally(() => inFlight.delete(cycle));
    inFlight.add(cycle);
  }
  for (const task of tasks) start(task);

  return async () => {
    stopped = true;
    for (const timer of timers.values()) clearTimeout(timer);
    await Promise.all(inFlight);
  };
}
