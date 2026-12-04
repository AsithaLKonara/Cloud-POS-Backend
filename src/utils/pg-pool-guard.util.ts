import type { Pool, PoolClient } from 'pg';
import { logger } from './logger';

const guardedClients = new WeakSet<object>();
const guardedPools = new WeakSet<object>();

/**
 * Serializes concurrent `.query()` calls on a checked-out pg PoolClient using a
 * per-connection FIFO promise chain. Prevents `pg` internal query queueing and
 * eliminates `DeprecationWarning: Calling client.query() when the client is already executing a query`.
 */
export function guardPoolClientQuery<T extends Pick<PoolClient, 'query'>>(client: T): T {
  if (!client || typeof client.query !== 'function' || guardedClients.has(client as object)) {
    return client;
  }
  guardedClients.add(client as object);

  const origQuery = client.query.bind(client) as (...args: any[]) => any;
  let queueTail: Promise<void> = Promise.resolve();

  const serializedQuery = (...args: any[]) => {
    const lastArg = args[args.length - 1];
    const hasCallback = typeof lastArg === 'function';
    const firstArg = args[0];
    const isSubmittable = Boolean(
      firstArg && typeof firstArg === 'object' && typeof firstArg.submit === 'function'
    );

    if (isSubmittable) {
      return origQuery(...args);
    }

    if (hasCallback) {
      const userCb = lastArg as (err: Error | null, res?: any) => void;
      const runCallbackQuery = () =>
        new Promise<void>((resolve) => {
          const wrappedArgs = [
            ...args.slice(0, -1),
            (err: Error | null, res?: any) => {
              resolve();
              userCb(err, res);
            },
          ];
          try {
            origQuery(...wrappedArgs);
          } catch (syncErr: any) {
            resolve();
            userCb(syncErr);
          }
        });

      queueTail = queueTail.then(runCallbackQuery, runCallbackQuery);
      return undefined;
    }

    const runPromiseQuery = async () => origQuery(...args);
    const execution = queueTail.then(runPromiseQuery, runPromiseQuery);
    queueTail = execution.then(
      () => undefined,
      () => undefined
    );
    return execution;
  };

  (client as any).query = serializedQuery;
  return client;
}

/**
 * Wraps a pg Pool so every checked-out PoolClient serializes concurrent queries
 * (such as Prisma 7 query-interpreter sibling `include` fetches inside a transaction),
 * and guards against unhandled idle pool errors.
 */
export function wrapPoolWithQuerySerializer<T extends Pick<Pool, 'connect' | 'on'>>(pool: T): T {
  if (!pool || typeof pool.connect !== 'function' || guardedPools.has(pool as object)) {
    return pool;
  }
  guardedPools.add(pool as object);

  if (typeof pool.on === 'function') {
    pool.on('error', (err: Error) => {
      logger.error('[PG Pool] Unexpected idle PostgreSQL client error:', err);
    });
  }

  const origConnect = pool.connect.bind(pool) as (...args: any[]) => any;

  (pool as any).connect = (...args: any[]) => {
    const callback = typeof args[0] === 'function' ? args[0] : undefined;
    if (callback) {
      return origConnect((err: Error | null, client?: PoolClient, release?: (err?: any) => void) => {
        if (!err && client) {
          guardPoolClientQuery(client);
        }
        callback(err, client, release);
      });
    }

    const connectResult = origConnect(...args);
    if (connectResult && typeof connectResult.then === 'function') {
      return connectResult.then((client: PoolClient) => guardPoolClientQuery(client));
    }
    return connectResult;
  };

  return pool;
}
