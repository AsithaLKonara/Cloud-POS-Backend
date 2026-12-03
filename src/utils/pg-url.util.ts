const PRISMA_ONLY_QUERY_PARAMS = [
  'schema',
  'connection_limit',
  'pool_timeout',
  'pgbouncer',
  'statement_cache_size',
];

/**
 * Removes Prisma-specific URI query parameters (such as `?schema=public`)
 * that libpq CLI tools (`pg_dump`, `pg_restore`, `psql`) reject.
 */
export function sanitizePostgresUrlForCli(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('DATABASE_URL is empty.');
  }

  const parsed = new URL(trimmed);
  for (const param of PRISMA_ONLY_QUERY_PARAMS) {
    parsed.searchParams.delete(param);
  }
  return parsed.toString();
}
