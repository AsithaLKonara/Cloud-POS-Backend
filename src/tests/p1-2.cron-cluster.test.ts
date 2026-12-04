import { isPrimarySchedulerWorker, runWithCronLock } from '../utils/cron-lock.util';
import { redisClient } from '../config/redis';

jest.mock('../config/redis', () => ({
  redisClient: {
    __isMock: true,
    status: 'ready',
    set: jest.fn(),
    get: jest.fn(),
    del: jest.fn(),
    eval: jest.fn(),
  },
}));

describe('P1.2 PM2 Cluster Cron Singleton & Distributed Lock', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map<string, string>();
    (redisClient as any).status = 'ready';
    (redisClient.set as jest.Mock).mockImplementation(async (key: string, val: string, ...args: any[]) => {
      const hasNx = args.includes('NX');
      if (hasNx && store.has(key)) {
        return null;
      }
      store.set(key, val);
      return 'OK';
    });
    (redisClient.get as jest.Mock).mockImplementation(async (key: string) => store.get(key) || null);
    (redisClient.del as jest.Mock).mockImplementation(async (key: string) => (store.delete(key) ? 1 : 0));
    ((redisClient as any).eval as jest.Mock).mockImplementation(
      async (_lua: string, _numKeys: number, key: string, expectedOwner: string) => {
        if (store.get(key) === expectedOwner) {
          store.delete(key);
          return 1;
        }
        return 0;
      }
    );
  });

  it('registers crons only on PM2 primary worker instance 0 or standalone non-test processes', () => {
    expect(isPrimarySchedulerWorker({ NODE_ENV: 'production', NODE_APP_INSTANCE: '0' })).toBe(true);
    expect(isPrimarySchedulerWorker({ NODE_ENV: 'production' })).toBe(true);
    expect(isPrimarySchedulerWorker({ NODE_ENV: 'production', NODE_APP_INSTANCE: '1' })).toBe(false);
    expect(isPrimarySchedulerWorker({ NODE_ENV: 'production', NODE_APP_INSTANCE: '2' })).toBe(false);
    expect(isPrimarySchedulerWorker({ NODE_ENV: 'test', NODE_APP_INSTANCE: '0' })).toBe(false);
  });

  it('executes concurrent cluster job invocations exactly once via Redis distributed lock', async () => {
    let runCount = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = runWithCronLock(
      'daily-saas-dunning',
      60000,
      async () => {
        runCount++;
        await firstGate;
        return 'worker-0';
      },
      { nowMs: 1796328000000 }
    );

    await new Promise((r) => setTimeout(r, 15));

    const res2 = await runWithCronLock(
      'daily-saas-dunning',
      60000,
      async () => {
        runCount++;
        return 'worker-1';
      },
      { nowMs: 1796328000000 }
    );

    expect(res2.executed).toBe(false);
    expect(res2.skippedReason).toBe('LOCKED');

    releaseFirst();
    const res1 = await p1;
    expect(res1.executed).toBe(true);
    expect(res1.result).toBe('worker-0');
    expect(runCount).toBe(1);
  });

  it('prevents duplicate execution within the same minute slot after rolling restart', async () => {
    let runCount = 0;
    const now = 1796328060000;

    const first = await runWithCronLock(
      'daily-db-backup',
      60000,
      async () => {
        runCount++;
      },
      { nowMs: now }
    );

    const secondSameMinute = await runWithCronLock(
      'daily-db-backup',
      60000,
      async () => {
        runCount++;
      },
      { nowMs: now + 5000 }
    );

    const thirdNextMinute = await runWithCronLock(
      'daily-db-backup',
      60000,
      async () => {
        runCount++;
      },
      { nowMs: now + 61000 }
    );

    expect(first.executed).toBe(true);
    expect(secondSameMinute.executed).toBe(false);
    expect(secondSameMinute.skippedReason).toBe('ALREADY_RAN_IN_SLOT');
    expect(thirdNextMinute.executed).toBe(true);
    expect(runCount).toBe(2);
  });
});
