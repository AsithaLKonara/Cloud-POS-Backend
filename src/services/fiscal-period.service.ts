import prisma from '../config/prisma';
import { requestContext } from '../context/RequestContext';

export class FiscalPeriodLockedError extends Error {
  public readonly statusCode = 423;
  public readonly code = 'FISCAL_PERIOD_LOCKED';
  public readonly periodKey: string;

  constructor(periodKey: string, date: Date) {
    const iso = date.toISOString().split('T')[0];
    super(`Fiscal period ${periodKey} is locked. Posting or modifying entries dated ${iso} is blocked.`);
    this.name = 'FiscalPeriodLockedError';
    this.periodKey = periodKey;
  }
}

export function resolveMonthPeriodBounds(periodKey: string): {
  periodKey: string;
  label: string;
  startDate: Date;
  endDate: Date;
} {
  const match = /^(\d{4})-(\d{2})$/.exec(periodKey.trim());
  if (!match) {
    throw new Error(`Invalid periodKey "${periodKey}". Expected YYYY-MM format (e.g. 2026-11).`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month in periodKey "${periodKey}".`);
  }

  const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return {
    periodKey: `${year}-${String(month).padStart(2, '0')}`,
    label: `${monthNames[month - 1]} ${year}`,
    startDate,
    endDate,
  };
}

export class FiscalPeriodService {
  static formatPeriodKey(dateInput: Date | string): string {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(d.getTime())) {
      throw new Error('Invalid date provided for fiscal period check.');
    }
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  /**
   * Throws FiscalPeriodLockedError if the supplied date falls within a locked fiscal period
   * for the active tenant.
   */
  static async assertDateOpen(
    tenantId: string | null | undefined,
    dateInput: Date | string,
    client?: any
  ): Promise<void> {
    const effectiveTenantId = tenantId ?? requestContext.getStore()?.tenantId ?? null;
    if (!effectiveTenantId) return;

    const targetDate = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(targetDate.getTime())) return;

    const db = client || prisma;
    if (!db?.fiscalPeriod?.findFirst) return;
    const periodKey = this.formatPeriodKey(targetDate);

    const lockedPeriod = await db.fiscalPeriod.findFirst({
      where: {
        tenantId: effectiveTenantId,
        status: 'LOCKED',
        OR: [
          { periodKey },
          {
            startDate: { lte: targetDate },
            endDate: { gte: targetDate },
          },
        ],
      },
    });

    if (lockedPeriod) {
      throw new FiscalPeriodLockedError(lockedPeriod.periodKey || periodKey, targetDate);
    }
  }

  static async listPeriods(tenantId?: string | null) {
    const where: any = {};
    if (tenantId) where.tenantId = tenantId;
    return await (prisma as any).fiscalPeriod.findMany({
      where,
      orderBy: [{ startDate: 'desc' }, { periodKey: 'desc' }],
    });
  }

  static async lockPeriod(
    tenantId: string,
    input: {
      periodKey: string;
      label?: string;
      startDate?: string;
      endDate?: string;
      notes?: string;
      lockedById?: string;
      lockedByEmail?: string;
    }
  ) {
    if (!tenantId) throw new Error('Tenant context required to lock a fiscal period.');
    const bounds = resolveMonthPeriodBounds(input.periodKey);
    const startDate = input.startDate ? new Date(input.startDate) : bounds.startDate;
    const endDate = input.endDate ? new Date(input.endDate) : bounds.endDate;
    const label = input.label?.trim() || bounds.label;

    return await (prisma as any).fiscalPeriod.upsert({
      where: {
        tenantId_periodKey: {
          tenantId,
          periodKey: bounds.periodKey,
        },
      },
      update: {
        label,
        startDate,
        endDate,
        status: 'LOCKED',
        lockedById: input.lockedById || null,
        lockedByEmail: input.lockedByEmail || null,
        lockedAt: new Date(),
        notes: input.notes || null,
      },
      create: {
        tenantId,
        periodKey: bounds.periodKey,
        label,
        startDate,
        endDate,
        status: 'LOCKED',
        lockedById: input.lockedById || null,
        lockedByEmail: input.lockedByEmail || null,
        lockedAt: new Date(),
        notes: input.notes || null,
      },
    });
  }

  static async unlockPeriod(tenantId: string, periodKeyOrId: string, notes?: string) {
    if (!tenantId) throw new Error('Tenant context required to reopen a fiscal period.');
    const existing = await (prisma as any).fiscalPeriod.findFirst({
      where: {
        tenantId,
        OR: [{ id: periodKeyOrId }, { periodKey: periodKeyOrId }],
      },
    });

    if (!existing) {
      throw new Error(`Fiscal period "${periodKeyOrId}" not found.`);
    }

    return await (prisma as any).fiscalPeriod.update({
      where: { id: existing.id },
      data: {
        status: 'OPEN',
        reopenedAt: new Date(),
        ...(notes !== undefined ? { notes } : {}),
      },
    });
  }
}
