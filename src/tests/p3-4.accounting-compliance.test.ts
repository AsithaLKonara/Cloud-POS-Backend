import prisma from '../config/prisma';
import {
  FiscalPeriodLockedError,
  FiscalPeriodService,
} from '../services/fiscal-period.service';
import { AccountingPostingService } from '../services/accounting-posting.service';
import { GeneralLedgerService } from '../services/gl.service';
import { expenseService } from '../services/expense.service';
import { TaxReportService } from '../services/tax-report.service';

jest.mock('../config/prisma', () => {
  const db: any = {
    fiscalPeriod: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    chartOfAccount: {
      findFirst: jest.fn(),
      create: jest.fn(),
      count: jest.fn(),
    },
    journalEntry: {
      findFirst: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
    },
    journalEntryLine: {
      findMany: jest.fn(),
    },
    orderSequence: {
      upsert: jest.fn(),
    },
    branch: {
      findUnique: jest.fn(),
    },
    branchExpense: {
      create: jest.fn(),
      findUnique: jest.fn(),
      delete: jest.fn(),
    },
    order: {
      findMany: jest.fn(),
    },
    returnRequest: {
      findMany: jest.fn(),
    },
    vendorBill: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn(async (cb: any) => cb(db)),
  };
  return { __esModule: true, default: db };
});

describe('P3.4 Enterprise Accounting: GL Auto-Posting, Fiscal Period Locks & VAT/SSCL Reports', () => {
  const mockedPrisma = prisma as any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedPrisma.$transaction.mockImplementation(async (cb: any) => cb(mockedPrisma));
    mockedPrisma.fiscalPeriod.findFirst.mockResolvedValue(null);
    mockedPrisma.orderSequence.upsert.mockResolvedValue({ prefix: 'JE', lastValue: 101 });
    mockedPrisma.chartOfAccount.findFirst.mockImplementation(async ({ where }: any) => ({
      id: `acc-${where.code}`,
      code: where.code,
      name: `Account ${where.code}`,
      type: where.code.startsWith('6') || where.code.startsWith('5') ? 'EXPENSE' : where.code.startsWith('4') ? 'REVENUE' : where.code.startsWith('2') ? 'LIABILITY' : 'ASSET',
    }));
    mockedPrisma.journalEntry.create.mockImplementation(async ({ data }: any) => ({
      id: 'je-created-1',
      ...data,
    }));
  });

  it('posts balanced E-Commerce sale journal splitting Net Revenue (4000) and Output VAT (2100) idempotently', async () => {
    mockedPrisma.journalEntry.findFirst.mockResolvedValueOnce(null);

    const entry = await AccountingPostingService.postOrderSaleJournal({
      id: 'ord-ecom-1',
      orderNumber: 'ORD-5001',
      tenantId: 'tenant-1',
      type: 'ECOMMERCE',
      paymentMethod: 'PAYHERE',
      paymentStatus: 'PAID',
      total: 11800,
      tax: 1800,
      createdAt: new Date('2026-12-04T10:00:00Z'),
    });

    expect(entry).toBeTruthy();
    expect(mockedPrisma.journalEntry.create).toHaveBeenCalledTimes(1);
    const createdData = mockedPrisma.journalEntry.create.mock.calls[0][0].data;
    expect(createdData.lines.create).toEqual([
      expect.objectContaining({ accountId: 'acc-1020', debit: 11800, credit: 0 }),
      expect.objectContaining({ accountId: 'acc-4000', debit: 0, credit: 10000 }),
      expect.objectContaining({ accountId: 'acc-2100', debit: 0, credit: 1800 }),
    ]);

    // Second call finds existing journal by reference and skips duplicate posting
    mockedPrisma.journalEntry.findFirst.mockResolvedValueOnce({ id: 'je-created-1', reference: 'ORD-5001' });
    const dup = await AccountingPostingService.postOrderSaleJournal({
      id: 'ord-ecom-1',
      orderNumber: 'ORD-5001',
      tenantId: 'tenant-1',
      type: 'ECOMMERCE',
      paymentMethod: 'PAYHERE',
      paymentStatus: 'PAID',
      total: 11800,
      tax: 1800,
    });
    expect(dup.id).toBe('je-created-1');
    expect(mockedPrisma.journalEntry.create).toHaveBeenCalledTimes(1);
  });

  it('posts proportional contra-revenue & VAT reversal journal on order refund', async () => {
    await AccountingPostingService.postOrderRefundJournal(
      {
        id: 'ord-ecom-2',
        orderNumber: 'ORD-5002',
        tenantId: 'tenant-1',
        type: 'ECOMMERCE',
        paymentMethod: 'CARD',
        total: 11800,
        tax: 1800,
      },
      5900,
      'CARD',
      'REF-ORD-5002'
    );

    const createdData = mockedPrisma.journalEntry.create.mock.calls[0][0].data;
    expect(createdData.reference).toBe('REF-ORD-5002');
    expect(createdData.lines.create).toEqual([
      expect.objectContaining({ accountId: 'acc-4000', debit: 5000, credit: 0 }),
      expect.objectContaining({ accountId: 'acc-2100', debit: 900, credit: 0 }),
      expect.objectContaining({ accountId: 'acc-1020', debit: 0, credit: 5900 }),
    ]);
  });

  it('maps BranchExpense categories to GL accounts and blocks backdated expense create/delete inside locked fiscal period', async () => {
    mockedPrisma.branch.findUnique.mockResolvedValue({ id: 'br-1', tenantId: 'tenant-1' });
    mockedPrisma.branchExpense.create.mockResolvedValue({
      id: 'exp-12345678',
      branchId: 'br-1',
      tenantId: 'tenant-1',
      category: 'RENT',
      title: 'Warehouse Lease',
      amount: 120000,
      date: new Date('2026-12-01T00:00:00Z'),
    });

    await expenseService.createExpense({
      branchId: 'br-1',
      category: 'RENT',
      title: 'Warehouse Lease',
      amount: 120000,
      date: '2026-12-01',
    });

    const jeLines = mockedPrisma.journalEntry.create.mock.calls[0][0].data.lines.create;
    expect(jeLines).toEqual([
      expect.objectContaining({ accountId: 'acc-6010', debit: 120000, credit: 0 }),
      expect.objectContaining({ accountId: 'acc-1020', debit: 0, credit: 120000 }),
    ]);

    // Now lock 2026-11 and verify both createExpense and deleteExpense throw FiscalPeriodLockedError
    mockedPrisma.fiscalPeriod.findFirst.mockResolvedValueOnce({
      id: 'fp-1',
      periodKey: '2026-11',
      status: 'LOCKED',
    });

    await expect(
      expenseService.createExpense({
        branchId: 'br-1',
        category: 'ELECTRICITY',
        title: 'Nov Power Bill',
        amount: 25000,
        date: '2026-11-15',
      })
    ).rejects.toThrow(FiscalPeriodLockedError);

    mockedPrisma.branchExpense.findUnique.mockResolvedValueOnce({
      id: 'exp-old-nov',
      tenantId: 'tenant-1',
      date: new Date('2026-11-20T00:00:00Z'),
    });
    mockedPrisma.fiscalPeriod.findFirst.mockResolvedValueOnce({
      id: 'fp-1',
      periodKey: '2026-11',
      status: 'LOCKED',
    });

    await expect(expenseService.deleteExpense('exp-old-nov')).rejects.toThrow(FiscalPeriodLockedError);
    expect(mockedPrisma.branchExpense.delete).not.toHaveBeenCalled();
  });

  it('rejects manual GL journal entries posted inside a locked fiscal period', async () => {
    mockedPrisma.fiscalPeriod.findFirst.mockResolvedValueOnce({
      id: 'fp-1',
      periodKey: '2026-10',
      status: 'LOCKED',
    });

    await expect(
      GeneralLedgerService.postJournalEntry({
        tenantId: 'tenant-1',
        date: new Date('2026-10-25T12:00:00Z'),
        description: 'Backdated adjustment',
        lines: [
          { accountCode: '6090', debit: 5000, credit: 0 },
          { accountCode: '1010', debit: 0, credit: 5000 },
        ],
      })
    ).rejects.toThrow(FiscalPeriodLockedError);
    expect(mockedPrisma.journalEntry.create).not.toHaveBeenCalled();
  });

  it('computes VAT/SSCL filing return across POS, E-Commerce, Refunds, VendorBill input VAT & GL 2100', async () => {
    mockedPrisma.order.findMany.mockResolvedValue([
      { id: 'o1', type: 'POS', subtotal: 59000, tax: 9000, total: 59000, loyaltyDiscount: 0 },
      { id: 'o2', type: 'ECOMMERCE', subtotal: 59000, tax: 9000, total: 59000, loyaltyDiscount: 0 },
    ]);
    mockedPrisma.returnRequest.findMany.mockResolvedValue([
      { id: 'r1', refundAmount: 11800 },
    ]);
    mockedPrisma.vendorBill.findMany.mockResolvedValue([
      { id: 'vb1', subtotal: 20000, tax: 3600, total: 23600 },
    ]);
    mockedPrisma.journalEntryLine.findMany.mockResolvedValue([
      { debit: 0, credit: 18000 },
      { debit: 1800, credit: 0 },
    ]);
    mockedPrisma.fiscalPeriod.findMany.mockResolvedValue([
      { periodKey: '2026-11', status: 'LOCKED' },
    ]);

    const report = await TaxReportService.generateVatSsclReport({
      tenantId: 'tenant-1',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      vatRate: 18,
      ssclRate: 2.5,
    });

    expect(report.posSales.netTotal).toBe(59000);
    expect(report.ecommerceSales.netTotal).toBe(59000);
    expect(report.summary.grossTurnover).toBe(118000);
    expect(report.summary.totalRefunded).toBe(11800);
    expect(report.summary.netTaxableTurnover).toBe(106200);
    expect(report.summary.calculatedOutputVat).toBe(16200);
    expect(report.summary.taxableBaseExVat).toBe(90000);
    expect(report.summary.ssclPayable).toBe(2250);
    expect(report.summary.inputVatCredit).toBe(3600);
    expect(report.summary.netTaxPayable).toBe(14850); // 16200 + 2250 - 3600
    expect(report.glTaxAccount2100.netGlLiability).toBe(16200);
    expect(report.period.lockedPeriods).toEqual(['2026-11']);
  });
});
