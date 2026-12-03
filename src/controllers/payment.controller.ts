import { Request, Response, NextFunction } from "express";
import prisma from "../config/prisma";

const isPaidStatus = (s?: string | null) => ['paid', 'success', 'completed'].includes((s || '').toLowerCase());
const isPendingStatus = (s?: string | null) => ['pending', 'unpaid', 'awaiting_payment'].includes((s || '').toLowerCase());
const isFailedStatus = (s?: string | null) => ['failed', 'cancelled', 'rejected'].includes((s || '').toLowerCase());
const isRefundedStatus = (s?: string | null) => ['refunded', 'refund', 'reversed'].includes((s || '').toLowerCase());

/**
 * Ensures PaymentTransaction rows exist for historical orders and approved/refunded RMAs
 * so transactions and revenue KPIs remain consistent.
 */
async function syncMissingPaymentTransactions(tenantId?: string | null, isPlatformAdmin?: boolean) {
  try {
    const tenantScope = tenantId && !isPlatformAdmin ? { tenantId } : {};

    // 1. Backfill orders that have zero PaymentTransaction rows
    const ordersWithoutTx = await prisma.order.findMany({
      where: {
        payments: { none: {} },
        ...tenantScope,
      },
      take: 50,
    });

    for (const ord of ordersWithoutTx) {
      const wasPaidBeforeRefund =
        ord.paymentStatus === 'PAID' ||
        ord.paymentStatus === 'REFUNDED' ||
        ord.paymentStatus === 'PARTIALLY_REFUNDED';

      await prisma.paymentTransaction.create({
        data: {
          orderId: ord.id,
          customerId: ord.customerId,
          gateway: ord.paymentMethod || 'CASH',
          method: ord.paymentMethod || 'CASH',
          amount: ord.total,
          status: wasPaidBeforeRefund ? 'Paid' : ord.paymentStatus === 'FAILED' ? 'Failed' : 'Pending',
          createdAt: ord.createdAt,
        },
      }).catch(() => {});

      if (ord.paymentStatus === 'REFUNDED' && ord.total > 0) {
        await prisma.paymentTransaction.create({
          data: {
            orderId: ord.id,
            customerId: ord.customerId,
            gateway: ord.paymentMethod || 'CASH',
            method: 'REFUND',
            amount: -Math.abs(ord.total),
            status: 'Refunded',
            createdAt: ord.updatedAt || ord.createdAt,
          },
        }).catch(() => {});
      }
    }

    // 2. Backfill approved/completed/refunded ReturnRequests missing a Refunded PaymentTransaction
    const refundedReturns = await prisma.returnRequest.findMany({
      where: {
        status: { in: ['APPROVED', 'COMPLETED', 'REFUNDED'] },
        refundAmount: { gt: 0 },
        orderId: { not: null },
        order: {
          ...tenantScope,
          payments: {
            none: {
              status: { in: ['Refunded', 'REFUNDED'] },
            },
          },
        },
      },
      include: { order: { include: { payments: { select: { status: true, amount: true } } } } },
      take: 50,
    });

    for (const ret of refundedReturns) {
      if (!ret.orderId || !ret.order) continue;
      const alreadyHasRefundTx = ret.order.payments?.some(
        (p) => isRefundedStatus(p.status) || p.amount < 0
      );
      if (alreadyHasRefundTx) continue;
      await prisma.paymentTransaction.create({
        data: {
          orderId: ret.orderId,
          customerId: ret.customerId || ret.order.customerId,
          gateway: ret.order.paymentMethod || 'CASH',
          method: 'REFUND',
          amount: -Math.abs(ret.refundAmount),
          status: 'Refunded',
          createdAt: ret.updatedAt || ret.createdAt,
        },
      }).catch(() => {});
    }

    // 3. Backfill orders marked REFUNDED without a Refunded PaymentTransaction
    const refundedOrders = await prisma.order.findMany({
      where: {
        paymentStatus: 'REFUNDED',
        total: { gt: 0 },
        ...tenantScope,
        payments: {
          none: {
            status: { in: ['Refunded', 'REFUNDED'] },
          },
        },
      },
      take: 50,
    });

    for (const ord of refundedOrders) {
      await prisma.paymentTransaction.create({
        data: {
          orderId: ord.id,
          customerId: ord.customerId,
          gateway: ord.paymentMethod || 'CASH',
          method: 'REFUND',
          amount: -Math.abs(ord.total),
          status: 'Refunded',
          createdAt: ord.updatedAt || ord.createdAt,
        },
      }).catch(() => {});
    }
  } catch {
    // Soft-fail auto-sync
  }
}

export const handleWebhook = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const provider = req.params.provider as string;
    const signature = req.headers['x-webhook-signature'] as string | undefined;

    const { paymentService } = require('../services/payment.service');
    const result = await paymentService.handleWebhook(provider, req.body, signature);

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const handlePaymentReturn = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderId = req.query.orderId as string;
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    res.redirect(`${frontendUrl}/checkout/success?orderNumber=${orderId}`);
  } catch (error) {
    next(error);
  }
};

export const handlePaymentCancel = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderId = req.query.orderId as string;
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    res.redirect(`${frontendUrl}/checkout/failed?orderNumber=${orderId}`);
  } catch (error) {
    next(error);
  }
};

export const retryPayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderNumber = req.params.orderNumber as string;
    const { paymentMethod } = req.body;

    const order = await prisma.order.findFirst({ where: { orderNumber } });
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    await prisma.order.update({
      where: { id: order.id },
      data: {
        paymentMethod: paymentMethod,
        status: paymentMethod?.toLowerCase() === 'cod' ? 'PENDING' : 'AWAITING_PAYMENT',
      },
    });

    const { paymentService } = require('../services/payment.service');
    const paymentInfo = await paymentService.initiatePayment(order.id, paymentMethod);

    res.status(200).json({ success: true, payment: paymentInfo });
  } catch (error) {
    next(error);
  }
};

function buildPaymentWhere(req: Request) {
  const gateway = req.query.gateway as string;
  const search = req.query.search as string;
  const status = req.query.status as string;
  const startDate = req.query.startDate as string;
  const endDate = req.query.endDate as string;

  const user = (req as any).user;
  const tenantId = user?.tenantId;
  const branchId = user?.branchId;
  const isPlatformAdmin =
    user?.isPlatformAdmin ||
    user?.roles?.some((r: string) => ['SUPER_PLATFORM_ADMIN', 'SUPER_ADMIN', 'Super Admin'].includes(r));

  const where: any = {};
  if (tenantId && !isPlatformAdmin) {
    where.order = { ...where.order, tenantId };
  }
  if (branchId && !isPlatformAdmin) {
    where.order = { ...where.order, branchId };
  }
  if (gateway && gateway !== 'All') {
    where.gateway = { equals: gateway, mode: 'insensitive' };
  }
  if (status && status !== 'All') {
    where.status = { equals: status, mode: 'insensitive' };
  }
  if (startDate && endDate) {
    where.createdAt = {
      gte: new Date(startDate),
      lte: new Date(endDate + 'T23:59:59.999Z'),
    };
  }
  if (search) {
    where.OR = [
      { id: { contains: search, mode: 'insensitive' } },
      { order: { orderNumber: { contains: search, mode: 'insensitive' } } },
      { customer: { firstName: { contains: search, mode: 'insensitive' } } },
      { customer: { lastName: { contains: search, mode: 'insensitive' } } },
    ];
  }

  return { where, tenantId, isPlatformAdmin };
}

export const getPaymentTransactions = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const skip = (page - 1) * limit;

    const { where, tenantId, isPlatformAdmin } = buildPaymentWhere(req);
    await syncMissingPaymentTransactions(tenantId, isPlatformAdmin);

    const [transactions, total] = await Promise.all([
      prisma.paymentTransaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: true,
          order: { select: { id: true, orderNumber: true, total: true, paymentStatus: true } },
        },
      }),
      prisma.paymentTransaction.count({ where }),
    ]);

    const mappedTransactions = transactions.map((t: any) => {
      const isRefund = isRefundedStatus(t.status) || t.amount < 0;
      const absAmt = Math.abs(Number(t.amount) || 0);
      const signedAmount = isRefund ? -absAmt : absAmt;

      return {
        id: t.id,
        order: t.order?.orderNumber || 'Unknown',
        orderId: t.orderId,
        customer: t.customer ? `${t.customer.firstName || ''} ${t.customer.lastName || ''}`.trim() : 'Guest',
        gateway: t.gateway,
        method: t.method,
        amount: signedAmount,
        amountStr: `${isRefund ? '-Rs. ' : 'Rs. '}${absAmt.toLocaleString()}`,
        isRefund,
        status: t.status,
        created: t.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        date: t.createdAt.toISOString().split('T')[0],
      };
    });

    res.status(200).json({
      success: true,
      data: mappedTransactions,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getPaymentKpis = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { where, tenantId, isPlatformAdmin } = buildPaymentWhere(req);
    // Do not filter KPI overview by a single status query unless explicitly requested
    delete where.status;
    delete where.OR;

    await syncMissingPaymentTransactions(tenantId, isPlatformAdmin);

    const transactions = await prisma.paymentTransaction.findMany({
      where,
      orderBy: { createdAt: 'asc' },
    });

    const paidTxs = transactions.filter((t: any) => isPaidStatus(t.status) && t.amount >= 0);
    const pendingTxs = transactions.filter((t: any) => isPendingStatus(t.status));
    const failedTxs = transactions.filter((t: any) => isFailedStatus(t.status));
    const refundedTxs = transactions.filter((t: any) => isRefundedStatus(t.status) || t.amount < 0);

    const grossAmount = paidTxs.reduce((acc: number, t: any) => acc + Math.abs(t.amount), 0);
    const refundedAmount = refundedTxs.reduce((acc: number, t: any) => acc + Math.abs(t.amount), 0);
    const totalAmount = Number((grossAmount - refundedAmount).toFixed(2));
    const pendingAmount = pendingTxs.reduce((acc: number, t: any) => acc + Math.abs(t.amount), 0);

    const successfulCount = paidTxs.length;
    const pendingCount = pendingTxs.length;
    const failedCount = failedTxs.length;
    const refundedCount = refundedTxs.length;
    const totalCount = transactions.length;
    const successRate = totalCount > 0 ? Math.round((successfulCount / totalCount) * 100) : 0;

    // Aggregations for daily revenue & gateway breakdown (deducting refunds)
    const chartMap: Record<string, { gross: number; pending: number; refunded: number }> = {};
    const gatewayMap: Record<string, { grossValue: number; refundedValue: number; transactions: number }> = {};

    transactions.forEach((t: any) => {
      const dateStr = t.createdAt.toISOString().split('T')[0];
      if (!chartMap[dateStr]) chartMap[dateStr] = { gross: 0, pending: 0, refunded: 0 };

      const gw = t.gateway || t.method || 'CASH';
      if (!gatewayMap[gw]) gatewayMap[gw] = { grossValue: 0, refundedValue: 0, transactions: 0 };

      const absAmt = Math.abs(Number(t.amount) || 0);
      if (isRefundedStatus(t.status) || t.amount < 0) {
        chartMap[dateStr]!.refunded += absAmt;
        gatewayMap[gw]!.refundedValue += absAmt;
        gatewayMap[gw]!.transactions += 1;
      } else if (isPaidStatus(t.status)) {
        chartMap[dateStr]!.gross += absAmt;
        gatewayMap[gw]!.grossValue += absAmt;
        gatewayMap[gw]!.transactions += 1;
      } else if (isPendingStatus(t.status)) {
        chartMap[dateStr]!.pending += absAmt;
      }
    });

    const chartData = Object.keys(chartMap)
      .sort()
      .map((date) => {
        const day = chartMap[date]!;
        return {
          date,
          gross: Number(day.gross.toFixed(2)),
          collected: Number((day.gross - day.refunded).toFixed(2)),
          pending: Number(day.pending.toFixed(2)),
          refunded: Number(day.refunded.toFixed(2)),
        };
      });

    const gatewayData = Object.keys(gatewayMap)
      .map((name) => {
        const g = gatewayMap[name]!;
        const netValue = Number(Math.max(0, g.grossValue - g.refundedValue).toFixed(2));
        return {
          name,
          value: netValue,
          grossValue: Number(g.grossValue.toFixed(2)),
          refundedValue: Number(g.refundedValue.toFixed(2)),
          transactions: g.transactions,
        };
      })
      .filter((g) => g.grossValue > 0 || g.refundedValue > 0);

    res.status(200).json({
      success: true,
      data: {
        grossAmount: Number(grossAmount.toFixed(2)),
        refundedAmount: Number(refundedAmount.toFixed(2)),
        totalAmount,
        pendingAmount: Number(pendingAmount.toFixed(2)),
        successfulCount: successfulCount.toString(),
        pendingCount: pendingCount.toString(),
        failedCount: failedCount.toString(),
        refundedCount: refundedCount.toString(),
        successRate,
        chartData,
        gatewayData,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getPaymentTransactionById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id as string;
    const user = (req as any).user;
    const tenantId = user?.tenantId;
    const isPlatformAdmin =
      user?.isPlatformAdmin ||
      user?.roles?.some((r: string) => ['SUPER_PLATFORM_ADMIN', 'SUPER_ADMIN', 'Super Admin'].includes(r));

    const tx = await prisma.paymentTransaction.findFirst({
      where: {
        id,
        ...(tenantId && !isPlatformAdmin ? { order: { tenantId } } : {}),
      },
      include: {
        customer: true,
        order: {
          include: {
            payments: { orderBy: { createdAt: 'desc' } },
          },
        },
      },
    });

    if (!tx) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }

    const totalRefundedOnOrder = (tx.order?.payments || [])
      .filter((p: any) => isRefundedStatus(p.status) || p.amount < 0)
      .reduce((acc: number, p: any) => acc + Math.abs(p.amount), 0);

    res.status(200).json({
      success: true,
      data: {
        id: tx.id,
        orderId: tx.orderId,
        orderNumber: tx.order?.orderNumber || 'Unknown',
        orderTotal: tx.order?.total || Math.abs(tx.amount),
        paymentStatus: tx.order?.paymentStatus || tx.status,
        customerName: tx.customer
          ? `${tx.customer.firstName || ''} ${tx.customer.lastName || ''}`.trim() || tx.customer.email || 'Guest'
          : 'Walk-in / Guest',
        gateway: tx.gateway,
        method: tx.method,
        amount: tx.amount,
        status: tx.status,
        isRefund: isRefundedStatus(tx.status) || tx.amount < 0,
        totalRefundedOnOrder,
        remainingRefundable: Math.max(0, Math.abs(tx.amount) - totalRefundedOnOrder),
        createdAt: tx.createdAt,
        updatedAt: tx.updatedAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const processTransactionRefund = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id as string;
    const { amount, reason } = req.body;

    const user = (req as any).user;
    const tenantId = user?.tenantId;
    const isPlatformAdmin =
      user?.isPlatformAdmin ||
      user?.roles?.some((r: string) => ['SUPER_PLATFORM_ADMIN', 'SUPER_ADMIN', 'Super Admin'].includes(r));

    const tx = await prisma.paymentTransaction.findFirst({
      where: {
        id,
        ...(tenantId && !isPlatformAdmin ? { order: { tenantId } } : {}),
      },
      include: {
        order: {
          include: {
            items: true,
            payments: true,
          },
        },
      },
    });

    if (!tx || !tx.order) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }
    if (!isPaidStatus(tx.status) || tx.amount <= 0) {
      return res.status(400).json({ success: false, message: 'Only paid transactions can be refunded' });
    }

    const alreadyRefunded = tx.order.payments
      .filter((p: any) => isRefundedStatus(p.status) || p.amount < 0)
      .reduce((acc: number, p: any) => acc + Math.abs(p.amount), 0);

    const maxRefundable = Math.max(0, tx.order.total - alreadyRefunded);
    if (maxRefundable <= 0) {
      return res.status(400).json({ success: false, message: 'This order has already been fully refunded' });
    }

    const requestedAmount = amount !== undefined ? Number(amount) : maxRefundable;
    if (isNaN(requestedAmount) || requestedAmount <= 0 || requestedAmount > maxRefundable + 0.01) {
      return res.status(400).json({
        success: false,
        message: `Refund amount must be between Rs. 0.01 and Rs. ${maxRefundable.toLocaleString()}`,
      });
    }

    const refundAmount = Number(Math.min(requestedAmount, maxRefundable).toFixed(2));
    const isFullRefund = alreadyRefunded + refundAmount >= tx.order.total - 0.01;

    const result = await prisma.$transaction(async (db) => {
      const refundTx = await db.paymentTransaction.create({
        data: {
          orderId: tx.orderId,
          customerId: tx.customerId,
          gateway: tx.gateway,
          method: 'REFUND',
          amount: -refundAmount,
          status: 'Refunded',
        },
      });

      await db.order.update({
        where: { id: tx.orderId },
        data: {
          paymentStatus: isFullRefund ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
          ...(isFullRefund ? { status: 'CANCELLED' } : {}),
        },
      });

      const rmaCount = await db.returnRequest.count();
      const rma = await db.returnRequest.create({
        data: {
          rmaId: `RET-TX-${10000 + rmaCount + 1}-${Date.now().toString().slice(-4)}`,
          orderId: tx.orderId,
          customerId: tx.customerId,
          status: 'REFUNDED',
          reason: reason || `Transaction Refund (${tx.gateway})`,
          adminNote: `Refunded via Finance Center for Tx ${tx.id}`,
          refundAmount,
        },
      });

      return { refundTx, rma };
    });

    // Restock items if full refund and order wasn't already cancelled/restocked
    if (isFullRefund && tx.order.status !== 'CANCELLED') {
      const { inventoryService } = require('../services/inventory.service');
      const branchId =
        tx.order.branchId ||
        (await prisma.branch.findFirst({ where: { OR: [{ name: 'Online' }, { code: 'ONLINE' }] } }))?.id;
      if (branchId) {
        for (const item of tx.order.items) {
          await inventoryService.adjustStock({
            variantId: item.variantId,
            branchId,
            type: 'RECEIVE',
            quantity: item.quantity,
            reason: `Order Refund Restock (${reason || tx.gateway})`,
            reference: tx.orderId,
          }).catch(() => {});
        }
      }
    }

    res.status(201).json({
      success: true,
      data: result.refundTx,
      message: `Refund of Rs. ${refundAmount.toLocaleString()} processed successfully`,
    });
  } catch (error) {
    next(error);
  }
};

export const getPaymentMethods = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const setting = await prisma.setting.findUnique({
      where: { key: 'PAYMENT_METHODS' },
    });

    if (setting && setting.value) {
      try {
        const methods = JSON.parse(setting.value);
        return res.status(200).json({ success: true, data: methods });
      } catch (e) {
        console.error('Failed to parse PAYMENT_METHODS setting', e);
      }
    }

    const defaultMethods = [
      { id: 'cod', name: 'Cash on delivery', type: 'offline', active: true },
      { id: 'mintpay', name: 'Mintpay', type: 'bnpl', active: true, badge: 'Pay Later' },
      { id: 'koko', name: 'Koko: BNPL', type: 'bnpl', active: true, badge: 'Pay Later' },
      { id: 'payzy', name: 'Payzy', type: 'gateway', active: true },
      { id: 'onepay', name: 'Bank Card / Bank Account', type: 'gateway', active: true },
    ];

    res.status(200).json({ success: true, data: defaultMethods });
  } catch (error) {
    next(error);
  }
};

export const getPaymentStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderNumber = req.params.orderNumber as string;
    const order = await prisma.order.findFirst({
      where: { orderNumber },
      select: { paymentStatus: true, status: true },
    });

    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    res.status(200).json({ success: true, paymentStatus: order.paymentStatus });
  } catch (error) {
    next(error);
  }
};
