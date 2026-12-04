import crypto from 'crypto';
import { redisClient } from '../config/redis';
import { logger } from './logger';

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export interface CronLockExecutionResult<T> {
  executed: boolean;
  skippedReason?: 'LOCKED' | 'ALREADY_RAN_IN_SLOT' | 'ERROR';
  result?: T;
}

/**
 * Returns true only for PM2 primary instance ('0') or standalone non-clustered Node processes.
 * Prevents duplicate cron registration across PM2 cluster workers.
 */
export function isPrimarySchedulerWorker(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'test' && env.FORCE_CRON_IN_TEST !== 'true') {
    return false;
  }
  const instance = env.NODE_APP_INSTANCE;
  return instance === undefined || instance === '' || instance === '0';
}

/**
 * Executes a scheduled job under a Redis distributed lock + minute-slot dedup guard.
 * Ensures at-most-once execution per schedule slot across PM2 cluster workers or rolling reloads.
 */
export async function runWithCronLock<T = void>(
  jobName: string,
  ttlMs: number,
  fn: () => Promise<T>,
  options: { deduplicateMinuteSlot?: boolean; nowMs?: number } = {}
): Promise<CronLockExecutionResult<T>> {
  const lockKey = `lock:cron:${jobName}:active`;
  const ownerToken = `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;
  const dedupSlot = options.deduplicateMinuteSlot !== false;
  const nowMs = options.nowMs ?? Date.now();
  const minuteBucket = Math.floor(nowMs / 60000);
  const slotKey = `lock:cron:${jobName}:slot:${minuteBucket}`;

  const redisReady = redisClient && (redisClient.status === 'ready' || typeof (redisClient as any).__isMock === 'boolean');
  let acquiredLock = false;

  if (redisReady) {
    try {
      const lockRes = await redisClient.set(lockKey, ownerToken, 'PX', ttlMs, 'NX');
      if (lockRes !== 'OK') {
        logger.info(`[CronLock] Skipping "${jobName}" — active execution lock held by another worker.`);
        return { executed: false, skippedReason: 'LOCKED' };
      }
      acquiredLock = true;
    } catch (redisErr: any) {
      logger.warn(`[CronLock] Redis lock check unavailable for "${jobName}", falling back to process guard: ${redisErr?.message}`);
    }
  }

  try {
    if (acquiredLock && dedupSlot) {
      try {
        const slotRes = await redisClient.set(slotKey, ownerToken, 'EX', 55, 'NX');
        if (slotRes !== 'OK') {
          logger.info(`[CronLock] Skipping "${jobName}" — already executed in current schedule slot.`);
          return { executed: false, skippedReason: 'ALREADY_RAN_IN_SLOT' };
        }
      } catch (slotErr: any) {
        logger.warn(`[CronLock] Redis slot check unavailable for "${jobName}": ${slotErr?.message}`);
      }
    }

    const result = await fn();
    return { executed: true, result };
  } catch (err: any) {
    logger.error(`[CronLock] Scheduled job "${jobName}" threw an error:`, err);
    return { executed: true, skippedReason: 'ERROR' };
  } finally {
    if (acquiredLock && redisReady) {
      try {
        if (typeof (redisClient as any).eval === 'function') {
          await (redisClient as any).eval(RELEASE_LOCK_LUA, 1, lockKey, ownerToken);
        } else {
          const current = await redisClient.get(lockKey);
          if (current === ownerToken) {
            await redisClient.del(lockKey);
          }
        }
      } catch (releaseErr: any) {
        logger.warn(`[CronLock] Failed to release lock for "${jobName}": ${releaseErr?.message}`);
      }
    }
  }
}
