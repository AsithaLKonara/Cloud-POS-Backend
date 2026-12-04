import prisma from '../config/prisma';

export interface VatSsclReportQuery {
  tenantId?: string | null;
  startDate?: string;
  endDate?: string;
  vatRate?: number;
  ssclRate?: number;
}

function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export class TaxReportService {
  /**
   * Generates a canonical VAT & SSCL tax filing report across POS sales, E-Commerce orders,
   * refunds/returns, vendor bill input VAT credits, and GL Account 2100 postings.
   */
  static async generateVatSsclReport(query: VatSsclReportQuery) {
    const now = new Date();
    const defaultStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
    const defaultEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));

    const start = query.startDate ? new Date(query.startDate) : defaultStart;
    const end = query.endDate ? new Date(query.endDate) : defaultEnd;
    if (query.endDate && query.endDate.length <= 10) {
      end.setUTCHours(23, 59, 59, 999);
    }

    const vatRate = query.vatRate !== undefined ? Number(query.vatRate) : 18;
    const ssclRate = query.ssclRate !== undefined ? Number(query.ssclRate) : 2.5;
    const tenantFilter = query.tenantId ? { tenantId: query.tenantId } : {};

    const [orders, refunds, vendorBills, taxAccountLines, periods] = await Promise.all([
      prisma.order.findMany({
        where: {
          ...tenantFilter,
          createdAt: { gte: start, lte: end },
          status: { not: 'CANCELLED' },
          paymentStatus: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
        },
        select: {
          id: true,
          type: true,
          subtotal: true,
          tax: true,
          total: true,
          loyaltyDiscount: true,
        },
      }),
      prisma.returnRequest.findMany({
        where: {
          order: query.tenantId ? { tenantId: query.tenantId } : undefined,
          createdAt: { gte: start, lte: end },
          status: 'REFUNDED',
        },
        select: {
          id: true,
          refundAmount: true,
        },
      }),
      (prisma as any).vendorBill.findMany({
        where: {
          ...tenantFilter,
          createdAt: { gte: start, lte: end },
          status: { not: 'VOID' },
        },
        select: {
          id: true,
          subtotal: true,
          tax: true,
          total: true,
        },
      }),
      (prisma as any).journalEntryLine.findMany({
        where: {
          account: {
            code: '2100',
            ...(query.tenantId ? { tenantId: query.tenantId } : {}),
          },
          journalEntry: {
            ...(query.tenantId ? { tenantId: query.tenantId } : {}),
            status: 'POSTED',
            date: { gte: start, lte: end },
          },
        },
        select: {
          debit: true,
          credit: true,
        },
      }),
      (prisma as any).fiscalPeriod.findMany({
        where: {
          ...tenantFilter,
          startDate: { lte: end },
          endDate: { gte: start },
        },
        orderBy: { startDate: 'desc' },
      }),
    ]);

    const posOrders = orders.filter((o) => o.type === 'POS');
    const ecomOrders = orders.filter((o) => o.type !== 'POS');

    const summarizeOrders = (rows: typeof orders) => ({
      orderCount: rows.length,
      grossSales: roundMoney(rows.reduce((s, r) => s + (r.subtotal || 0), 0)),
      discounts: roundMoney(rows.reduce((s, r) => s + (r.loyaltyDiscount || 0), 0)),
      recordedTax: roundMoney(rows.reduce((s, r) => s + (r.tax || 0), 0)),
      netTotal: roundMoney(rows.reduce((s, r) => s + (r.total || 0), 0)),
    });

    const posSales = summarizeOrders(posOrders);
    const ecommerceSales = summarizeOrders(ecomOrders);

    const grossTurnover = roundMoney(posSales.netTotal + ecommerceSales.netTotal);
    const totalRefunded = roundMoney(refunds.reduce((s: number, r: any) => s + (r.refundAmount || 0), 0));
    const netTaxableTurnover = Math.max(0, roundMoney(grossTurnover - totalRefunded));

    const recordedOutputTax = roundMoney(posSales.recordedTax + ecommerceSales.recordedTax);
    // Calculate statutory VAT component: use explicit tax where recorded, or VAT-inclusive extraction (turnover * r / (100 + r)) when tax=0
    const inclusiveVatFactor = vatRate > 0 ? vatRate / (100 + vatRate) : 0;
    const calculatedOutputVat =
      recordedOutputTax > 0
        ? Math.max(0, roundMoney(recordedOutputTax - totalRefunded * inclusiveVatFactor))
        : roundMoney(netTaxableTurnover * inclusiveVatFactor);

    const taxableBaseExVat = roundMoney(netTaxableTurnover - calculatedOutputVat);
    const ssclPayable = roundMoney(taxableBaseExVat * (ssclRate / 100));

    const inputVatCredit = roundMoney(
      vendorBills.reduce((s: number, b: any) => s + (b.tax || 0), 0)
    );
    const totalPurchases = roundMoney(
      vendorBills.reduce((s: number, b: any) => s + (b.total || 0), 0)
    );

    const glCredits = roundMoney(
      taxAccountLines.reduce((s: number, l: any) => s + (l.credit || 0), 0)
    );
    const glDebits = roundMoney(
      taxAccountLines.reduce((s: number, l: any) => s + (l.debit || 0), 0)
    );

    const totalOutputLevy = roundMoney(calculatedOutputVat + ssclPayable);
    const netTaxPayable = roundMoney(totalOutputLevy - inputVatCredit);

    return {
      period: {
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        vatRate,
        ssclRate,
        lockedPeriods: periods.filter((p: any) => p.status === 'LOCKED').map((p: any) => p.periodKey),
      },
      posSales,
      ecommerceSales,
      refundsAndReturns: {
        returnCount: refunds.length,
        totalRefunded,
        estimatedTaxCredit: roundMoney(totalRefunded * inclusiveVatFactor),
      },
      purchasesAndInputTax: {
        billCount: vendorBills.length,
        totalPurchases,
        inputVatCredit,
      },
      glTaxAccount2100: {
        creditsCollected: glCredits,
        debitsReversed: glDebits,
        netGlLiability: roundMoney(glCredits - glDebits),
      },
      summary: {
        grossTurnover,
        totalRefunded,
        netTaxableTurnover,
        taxableBaseExVat,
        recordedOutputTax,
        calculatedOutputVat,
        ssclPayable,
        totalOutputLevy,
        inputVatCredit,
        netTaxPayable,
      },
    };
  }
}
