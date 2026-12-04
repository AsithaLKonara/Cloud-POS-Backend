import fs from 'fs';
import path from 'path';
import { guardPoolClientQuery, wrapPoolWithQuerySerializer } from '../utils/pg-pool-guard.util';

describe('P1.3 Prisma Migrations Baseline & pg Client Concurrency Guard', () => {
  it('serializes concurrent Promise-mode queries on a single PoolClient FIFO without overlap', async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];

    const client = {
      query: jest.fn(async (sql: string) => {
        active++;
        maxActive = Math.max(maxActive, active);
        const delayMs = sql === 'Q1' ? 25 : sql === 'Q2' ? 5 : 10;
        await new Promise((r) => setTimeout(r, delayMs));
        order.push(sql);
        active--;
        return { rows: [{ sql }] };
      }),
    };

    guardPoolClientQuery(client as any);

    const results = await Promise.all([
      client.query('Q1'),
      client.query('Q2'),
      client.query('Q3'),
    ]);

    expect(maxActive).toBe(1);
    expect(order).toEqual(['Q1', 'Q2', 'Q3']);
    expect(results.map((r: any) => r.rows[0].sql)).toEqual(['Q1', 'Q2', 'Q3']);
  });

  it('continues processing subsequent queries (e.g., ROLLBACK) after a failing query', async () => {
    const order: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        order.push(sql);
        if (sql === 'FAIL_ME') {
          throw new Error('duplicate key value');
        }
        return { rows: [] };
      }),
    };

    guardPoolClientQuery(client as any);

    const [p1, p2] = [client.query('FAIL_ME'), client.query('ROLLBACK')];
    await expect(p1).rejects.toThrow('duplicate key value');
    await expect(p2).resolves.toEqual({ rows: [] });
    expect(order).toEqual(['FAIL_ME', 'ROLLBACK']);
  });

  it('serializes callback-mode queries and wraps pool.connect idempotently', async () => {
    let active = 0;
    let maxActive = 0;
    const callbackOrder: string[] = [];

    const sharedClient: any = {
      query: (sql: string, cb: (err: Error | null, res?: any) => void) => {
        active++;
        maxActive = Math.max(maxActive, active);
        setTimeout(() => {
          callbackOrder.push(sql);
          active--;
          cb(null, { command: sql });
        }, sql === 'CB1' ? 20 : 5);
      },
    };

    const listeners: Record<string, Function[]> = {};
    const mockPool: any = {
      on: jest.fn((event: string, fn: Function) => {
        listeners[event] = listeners[event] || [];
        listeners[event].push(fn);
      }),
      connect: jest.fn((cb?: any) => {
        if (typeof cb === 'function') {
          cb(null, sharedClient, jest.fn());
          return undefined;
        }
        return Promise.resolve(sharedClient);
      }),
    };

    // Call twice to verify idempotency
    wrapPoolWithQuerySerializer(mockPool);
    wrapPoolWithQuerySerializer(mockPool);

    expect(mockPool.on).toHaveBeenCalledTimes(1);
    expect(mockPool.on).toHaveBeenCalledWith('error', expect.any(Function));

    // Checkout same client via Promise and via callback (simulating reuse across pool checkouts)
    const c1 = await mockPool.connect();
    await new Promise<void>((resolve) => {
      mockPool.connect((_err: any, c2: any) => {
        expect(c2).toBe(c1);
        resolve();
      });
    });

    await Promise.all([
      new Promise<void>((resolve) => sharedClient.query('CB1', () => resolve())),
      new Promise<void>((resolve) => sharedClient.query('CB2', () => resolve())),
    ]);

    expect(maxActive).toBe(1);
    expect(callbackOrder).toEqual(['CB1', 'CB2']);
  });

  it('has valid Prisma baseline migration artifacts and safe migrate deploy script', () => {
    const backendRoot = path.resolve(__dirname, '../..');
    const repoRoot = path.resolve(backendRoot, '..');

    const lockFile = fs.readFileSync(path.join(backendRoot, 'prisma/migrations/migration_lock.toml'), 'utf8');
    const initSql = fs.readFileSync(path.join(backendRoot, 'prisma/migrations/0_init/migration.sql'), 'utf8');
    const deploySh = fs.readFileSync(path.join(repoRoot, 'scripts/deploy.sh'), 'utf8');

    expect(lockFile).toContain('provider = "postgresql"');
    expect(initSql).toContain('CREATE TABLE');
    expect(initSql).toContain('"Tenant"');
    expect(deploySh).toContain('npx prisma migrate deploy');
    expect(deploySh).not.toMatch(/npx\s+prisma\s+db\s+push/);
  });
});
