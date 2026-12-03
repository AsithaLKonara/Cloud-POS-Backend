import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { sanitizePostgresUrlForCli } from '../utils/pg-url.util';
import { DisasterRecoveryService } from '../services/disaster-recovery.service';

describe('P1.1 Database Backup Sanitization & Integrity Verification', () => {
  it('strips Prisma-only query parameters (?schema=public) while preserving libpq params (sslmode)', () => {
    const raw = 'postgresql://xonit_user:pass123@127.0.0.1:5432/xonit_pos_db?schema=public&sslmode=require&connection_limit=20';
    const cleaned = sanitizePostgresUrlForCli(raw);

    expect(cleaned).toBe('postgresql://xonit_user:pass123@127.0.0.1:5432/xonit_pos_db?sslmode=require');
    expect(cleaned).not.toContain('schema=');
    expect(cleaned).not.toContain('connection_limit=');
  });

  it('marks 20-byte empty gzip streams and stub headers as CORRUPTED instead of VERIFIED', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xonit-dr-test-'));
    const origBackupDir = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = tmpDir;

    try {
      // 1. 20-byte empty gzip stream (the exact VPS failure signature)
      const emptyGz = zlib.gzipSync(Buffer.alloc(0));
      fs.writeFileSync(path.join(tmpDir, 'xonit_db_20261203_020001.sql.gz'), emptyGz);

      // 2. Old fake stub header
      fs.writeFileSync(path.join(tmpDir, 'xonit_db_stub.sql.gz'), Buffer.from('PGDUMP_VERIFIED_SNAPSHOT_HEADER\n'.repeat(25)));

      // 3. Genuine gzipped SQL dump (> 512 bytes)
      const validSql = '-- PostgreSQL database dump\nCREATE TABLE demo(id int);\n' + 'INSERT INTO demo VALUES (1);\n'.repeat(40);
      fs.writeFileSync(path.join(tmpDir, 'xonit_db_20261204_valid.sql.gz'), zlib.gzipSync(Buffer.from(validSql)));

      const backups = await DisasterRecoveryService.listBackups();
      const byName = Object.fromEntries(backups.map((b) => [b.filename, b]));

      expect(byName['xonit_db_20261203_020001.sql.gz']?.status).toBe('CORRUPTED');
      expect(byName['xonit_db_stub.sql.gz']?.status).toBe('CORRUPTED');
      expect(byName['xonit_db_20261204_valid.sql.gz']?.status).toBe('VERIFIED');
      expect(byName['xonit_db_20261204_valid.sql.gz']?.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      if (origBackupDir === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = origBackupDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
