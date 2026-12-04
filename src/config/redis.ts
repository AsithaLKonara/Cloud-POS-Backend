import { Redis } from 'ioredis';
import * as dotenv from 'dotenv';

dotenv.config();

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

const isProduction = process.env.NODE_ENV === 'production';

export const redisClient = new Redis(redisUrl, {
  lazyConnect: Boolean(process.env.JEST_WORKER_ID || process.env.NODE_ENV === 'test'),
  maxRetriesPerRequest: 3,
  connectTimeout: 10000,
  enableOfflineQueue: false, // Do not queue commands forever if Redis is down
  tls: redisUrl.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
  retryStrategy(times) {
    if (process.env.JEST_WORKER_ID || process.env.NODE_ENV === 'test') {
      return null;
    }
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
});

redisClient.on('connect', () => {
  console.log(`✅ Connected to Redis: ${redisUrl.replace(/:[^:]*@/, ':***@')}`);
});

redisClient.on('error', (err) => {
  console.error('❌ Redis Error:', err.message);
});
