import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { RunQueue } from './journeys-runs.js';

export const RUNS_QUEUE_NAME = 'runs';
export const RUNS_DLQ_NAME = 'runs-dlq';

export interface RunJobPayload {
  runId: string;
}

/**
 * BullMQ queue adapter using jobId = runId to guarantee idempotent enqueueing.
 */
export class BullMqRunQueue implements RunQueue {
  private readonly connection: Redis;
  private readonly queue: Queue<RunJobPayload>;

  public constructor(redisUrl: string) {
    this.connection = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });
    this.queue = new Queue<RunJobPayload>(RUNS_QUEUE_NAME, {
      connection: this.connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
        removeOnComplete: { count: 100 },
        removeOnFail: false,
      },
    });
  }

  public async enqueueRun(runId: string): Promise<void> {
    await this.queue.add('execute-run', { runId }, { jobId: runId });
  }

  public async ping(): Promise<void> {
    await this.connection.ping();
  }

  public async close(): Promise<void> {
    await this.queue.close();
    await this.connection.quit();
  }
}
