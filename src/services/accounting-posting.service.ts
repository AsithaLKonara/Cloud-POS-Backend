import prisma from '../config/prisma';
import { GeneralLedgerService } from './gl.service';
import { FiscalPeriodLockedError, FiscalPeriodService } from './fiscal-period.service';

const EXPENSE_CATEGORY_ACCOUNT_MAP: Record<string, string> = {
  RENT: '6010',
  ELECTRICITY: '6020',
  WATER: '6020',
  UTILITIES: '6020',
  SALARY: '6030',
  WAGES: '6030',
  PAYROLL: '6030',
};

function roundMoney(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function resolveTenderAccountCode(method?: string | null): string {
  const normalized = (method || '').trim().toUpperCase();
  if (normalized === 'CASH' || normalized === 'POS_CASH') return '1010';
  if (normalized === 'CREDIT' || normalized === 'CREDIT_ACCOUNT' || normalized === 'STORE_CREDIT') {
    return '1100';
  }
  return '1020';
}

export function resolveExpenseAccountCode(category?: string | null): string {
  const normalized = (category || '').trim().toUpperCase();
  return EXPENSE_CATEGORY_ACCOUNT_MAP[normalized] || '6090';
}

export class AccountingPostingService {
  /**
   * Idempotently posts a paid POS or E-Commerce sale to the General Ledger,
   * separating Net Sales Revenue (4000) and Sales Tax / VAT Payable (2100).
   */
  static async postOrderSaleJournal(
    order: {
      id: string;
      orderNumber: string;
      tenantId?: string | null;
      type?: string | null;
      paymentMethod?: string | null;
      paymentStatus?: string | null;
      total: number;
      tax?: number | null;
      createdAt?: Date | string;
    },
    client?: any
  ) {
    const db = client || prisma;
    const tenantId = order.tenantId || null;
    const total = roundMoney(order.total);
    if (total <= 0) return null;

    if (order.paymentStatus && !['PAID', 'COMPLETED'].includes(order.paymentStatus.toUpperCase())) {
      return null;
    }

    const postingDate = order.createdAt ? new Date(order.createdAt) : new Date();
    await FiscalPeriodService.assertDateOpen(tenantId, postingDate, db);

    const existing = await db.journalEntry.findFirst({
      where: {
        ...(tenantId ? { tenantId } : {}),
        reference: order.orderNumber,
        status: 'POSTED',
      },
    });
    if (existing) return existing;

    const taxAmount = Math.min(total, Math.max(0, roundMoney(order.tax || 0)));
    const netRevenue = roundMoney(total - taxAmount);
    const tenderAccount = resolveTenderAccountCode(order.paymentMethod);
    const channelLabel = order.type === 'POS' ? 'POS Sale' : 'E-Commerce Sale';

    const lines: Array<{ accountCode: string; debit: number; credit: number; description?: string }> = [
      {
        accountCode: tenderAccount,
        debit: total,
        credit: 0,
        description: `${channelLabel} Settlement (${order.paymentMethod || 'ONLINE'})`,
      },
    ];

    if (netRevenue > 0) {
      lines.push({
        accountCode: '4000',
        debit: 0,
        credit: netRevenue,
        description: `${channelLabel} Revenue`,
      });
    }

    if (taxAmount > 0) {
      lines.push({
        accountCode: '2100',
        debit: 0,
        credit: taxAmount,
        description: 'Output VAT / Sales Tax Payable',
      });
    }

    return await GeneralLedgerService.postJournalEntry(
      {
        tenantId,
        date: postingDate,
        reference: order.orderNumber,
        description: `${channelLabel} #${order.orderNumber} via ${order.paymentMethod || 'ONLINE'}`,
        lines,
      },
      db
    );
  }

  /**
   * Posts a contra-revenue refund / RMA reversal entry to GL (Debit 4000 Revenue & 2100 Tax, Credit Cash/Bank).
   */
  static async postOrderRefundJournal(
    order: {
      id: string;
      orderNumber: string;
      tenantId?: string | null;
      type?: string | null;
      paymentMethod?: string | null;
      total: number;
      tax?: number | null;
    },
    refundAmount: number,
    refundMethod?: string | null,
    referenceCode?: string,
    client?: any
  ) {
    const db = client || prisma;
    const tenantId = order.tenantId || null;
    const amount = roundMoney(refundAmount);
    if (amount <= 0) return null;

    const postingDate = new Date();
    await FiscalPeriodService.assertDateOpen(tenantId, postingDate, db);

    const ref = referenceCode || `REF-${order.orderNumber}`;
    const taxRatio = order.total > 0 && (order.tax || 0) > 0 ? Math.min(1, (order.tax || 0) / order.total) : 0;
    const taxReversal = roundMoney(amount * taxRatio);
    const revenueReversal = roundMoney(amount - taxReversal);
    const refundAccount = resolveTenderAccountCode(refundMethod || order.paymentMethod);

    const lines: Array<{ accountCode: string; debit: number; credit: number; description?: string }> = [];
    if (revenueReversal > 0) {
      lines.push({
        accountCode: '4000',
        debit: revenueReversal,
        credit: 0,
        description: `Sales Refund Reversal #${order.orderNumber}`,
      });
    }
    if (taxReversal > 0) {
      lines.push({
        accountCode: '2100',
        debit: taxReversal,
        credit: 0,
        description: `Output VAT Reversal #${order.orderNumber}`,
      });
    }
    lines.push({
      accountCode: refundAccount,
      debit: 0,
      credit: amount,
      description: `Customer Refund Disbursement (${refundMethod || order.paymentMethod || 'CASH'})`,
    });

    return await GeneralLedgerService.postJournalEntry(
      {
        tenantId,
        date: postingDate,
        reference: ref,
        description: `Refund for Order #${order.orderNumber} (${refundMethod || order.paymentMethod || 'CASH'})`,
        lines,
      },
      db
    );
  }

  /**
   * Posts a Branch Expense to the General Ledger (Debit 6010/6020/6030/6090 Expense, Credit 1020 Bank).
   */
  static async postBranchExpenseJournal(
    expense: {
      id: string;
      tenantId?: string | null;
      category: string;
      title: string;
      amount: number;
      date: Date | string;
    },
    client?: any
  ) {
    const db = client || prisma;
    const tenantId = expense.tenantId || null;
    const amount = roundMoney(expense.amount);
    if (amount <= 0) return null;

    const expenseAccount = resolveExpenseAccountCode(expense.category);
    const reference = `EXP-${expense.id.slice(0, 8).toUpperCase()}`;

    return await GeneralLedgerService.postJournalEntry(
      {
        tenantId,
        date: expense.date ? new Date(expense.date) : new Date(),
        reference,
        description: `Branch Expense [${expense.category}]: ${expense.title}`,
        lines: [
          {
            accountCode: expenseAccount,
            debit: amount,
            credit: 0,
            description: `${expense.category}: ${expense.title}`,
          },
          {
            accountCode: '1020',
            debit: 0,
            credit: amount,
            description: 'Operating Bank / Petty Cash Payment',
          },
        ],
      },
      db
    );
  }

  /**
   * Executes optional GL posting safely while ALWAYS propagating FiscalPeriodLockedError.
   */
  static isFiscalLockError(err: unknown): boolean {
    return err instanceof FiscalPeriodLockedError;
  }
}
