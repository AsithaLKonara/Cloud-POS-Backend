import prisma from '../config/prisma';
import { requestContext } from '../context/RequestContext';
import { inventoryService } from './inventory.service';
import { AccountingPostingService } from './accounting-posting.service';
import { FiscalPeriodLockedError, FiscalPeriodService } from './fiscal-period.service';

export const returnService = {
  verifyOrderForReturn: async (orderNumber: string, email: string) => {
    const ctx = requestContext.getStore();
    const where: any = { orderNumber };
    if (ctx?.tenantId && !ctx.isPlatformAdmin) {
      where.tenantId = ctx.tenantId;
    }

    const order = await prisma.order.findFirst({
      where,
      include: {
        customer: true,
        items: {
          include: {
            variant: {
              include: { product: true }
            },
            returnItems: true
          }
        }
      }
    });

    if (!order) {
      throw new Error('Order not found.');
    }

    if (order.customer?.email !== email) {
      throw new Error('Order email does not match.');
    }

    // Filter out items that have already been fully returned
    const returnableItems = order.items.filter((item: any) => {
      const alreadyReturnedQty = item.returnItems.reduce((acc: number, r: any) => acc + r.quantity, 0);
      return alreadyReturnedQty < item.quantity;
    }).map((item: any) => {
      const alreadyReturnedQty = item.returnItems.reduce((acc: number, r: any) => acc + r.quantity, 0);
      return {
        id: item.id,
        quantity: item.quantity - alreadyReturnedQty,
        priceAtPurchase: item.priceAtPurchase,
        variant: {
          id: item.variant.id,
          name: item.variant.name,
          featuredImage: item.variant.featuredImage,
          product: {
            name: item.variant.product.name
          }
        }
      };
    });

    if (returnableItems.length === 0) {
      throw new Error('No items available to return for this order.');
    }

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      customerId: order.customerId,
      date: order.createdAt,
      items: returnableItems
    };
  },

  createReturn: async (orderId: string, items: { orderItemId: string, quantity: number, reason: string, details?: string }[]) => {
    const order = await prisma.order.findUnique({
      where: { id: orderId }
    });
    
    if (!order) throw new Error("Order not found");

    // Generate unique RMA
    const count = await prisma.returnRequest.count();
    const rmaId = `RET-${10000 + count + 1}`;

    // ── Duplicate guard ─────────────────────────────────────────────────────
    // Check if each item already has an active (non-REJECTED/REFUNDED) RMA that
    // covers its full requested quantity to prevent double returns/exchanges.
    for (const item of items) {
      const orderItem = await prisma.orderItem.findUnique({
        where: { id: item.orderItemId },
        include: {
          returnItems: {
            include: {
              returnRequest: { select: { status: true } }
            }
          }
        }
      });
      if (!orderItem) throw new Error(`Order item ${item.orderItemId} not found`);

      // Sum quantity already in active (non-terminal) RMAs
      const activeReturnedQty = orderItem.returnItems
        .filter(ri => !['REJECTED', 'REFUNDED'].includes(ri.returnRequest?.status || ''))
        .reduce((acc, ri) => acc + ri.quantity, 0);

      const alreadyFullyReturnedQty = orderItem.returnItems
        .filter(ri => ri.returnRequest?.status === 'REFUNDED')
        .reduce((acc, ri) => acc + ri.quantity, 0);

      const availableForReturn = orderItem.quantity - alreadyFullyReturnedQty - activeReturnedQty;

      if (item.quantity > availableForReturn) {
        if (availableForReturn <= 0) {
          throw new Error(
            `Item has already been fully returned or has a pending return/exchange in progress. ` +
            `Please wait for the existing RMA to be processed before submitting a new one.`
          );
        } else {
          throw new Error(
            `You requested to return ${item.quantity} units, but only ${availableForReturn} unit(s) are available for return ` +
            `(some are already in active RMA or fully refunded).`
          );
        }
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    // Calculate initial refund amount based on items
    let totalRefund = 0;
    for (const item of items) {
      const orderItem = await prisma.orderItem.findUnique({ where: { id: item.orderItemId }});
      if (orderItem) {
        totalRefund += orderItem.priceAtPurchase * item.quantity;
      }
    }

    const returnRequest = await prisma.returnRequest.create({
      data: {
        rmaId,
        orderId: order.id,
        customerId: order.customerId,
        reason: items[0]?.reason || 'Customer Return',
        customerNote: items[0]?.details || '',
        refundAmount: totalRefund,
        status: 'REQUESTED',
        items: {
          create: items.map(item => ({
            orderItemId: item.orderItemId,
            quantity: item.quantity,
          }))
        }
      },
      include: {
        items: true
      }
    });

    return returnRequest;
  },

  getReturns: async (page: number, limit: number, search?: string, status?: string, customerId?: string, origin?: string, type?: string) => {
    const skip = (page - 1) * limit;

    // Auto-sync any historical refunded/partially-refunded orders missing ReturnRequest rows
    try {
      const refundedOrdersMissingRma = await prisma.order.findMany({
        where: {
          paymentStatus: { in: ['REFUNDED', 'PARTIALLY_REFUNDED'] },
          returnRequests: { none: {} },
        },
        include: {
          payments: true,
        },
        take: 50,
      });

      for (const ord of refundedOrdersMissingRma) {
        const refundedSum = ord.payments
          .filter((p) => ['refunded', 'refund'].includes((p.status || '').toLowerCase()) || p.amount < 0)
          .reduce((acc, p) => acc + Math.abs(p.amount), 0);
        const refundAmt = refundedSum > 0 ? refundedSum : ord.total;
        const count = await prisma.returnRequest.count();
        await prisma.returnRequest.create({
          data: {
            rmaId: `RET-ORD-${10000 + count + 1}-${ord.id.slice(0, 4).toUpperCase()}`,
            orderId: ord.id,
            customerId: ord.customerId,
            status: 'REFUNDED',
            reason: ord.type === 'POS' ? 'POS Order Refund' : 'Order Refund',
            refundAmount: refundAmt,
            createdAt: ord.updatedAt || ord.createdAt,
          },
        }).catch(() => {});
      }
    } catch {
      // Soft-fail backfill
    }

    const andConditions: any[] = [];
    if (status && status !== 'ALL') {
      andConditions.push({ status });
    }

    if (customerId) {
      andConditions.push({ customerId });
    }

    if (origin && origin !== 'ALL') {
      if (origin === 'POS') {
        andConditions.push({
          OR: [
            { order: { type: 'POS' } },
            { order: { orderNumber: { startsWith: 'POS' } } },
            { reason: { contains: 'POS', mode: 'insensitive' } },
            { rmaId: { startsWith: 'RET-POS' } },
          ],
        });
      } else if (origin === 'COURIER') {
        andConditions.push({
          AND: [
            { OR: [{ order: { type: { not: 'POS' } } }, { orderId: null }] },
            { OR: [{ orderId: null }, { NOT: { order: { orderNumber: { startsWith: 'POS' } } } }] },
            { OR: [{ reason: null }, { NOT: { reason: { contains: 'POS', mode: 'insensitive' } } }] },
          ],
        });
      }
    }

    if (type && type !== 'ALL') {
      if (type === 'EXCHANGE') {
        andConditions.push({
          OR: [
            { reason: { contains: 'EXCHANGE', mode: 'insensitive' } },
            { customerNote: { contains: 'EXCHANGE', mode: 'insensitive' } },
            { reason: { contains: 'STORE_CREDIT', mode: 'insensitive' } },
          ],
        });
      } else if (type === 'REFUND') {
        andConditions.push({
          AND: [
            { OR: [{ reason: null }, { NOT: { reason: { contains: 'EXCHANGE', mode: 'insensitive' } } }] },
            { OR: [{ customerNote: null }, { NOT: { customerNote: { contains: 'EXCHANGE', mode: 'insensitive' } } }] },
          ],
        });
      }
    }

    if (search) {
      andConditions.push({
        OR: [
          { rmaId: { contains: search, mode: 'insensitive' } },
          { reason: { contains: search, mode: 'insensitive' } },
          { customer: { firstName: { contains: search, mode: 'insensitive' } } },
          { customer: { lastName: { contains: search, mode: 'insensitive' } } },
          { order: { orderNumber: { contains: search, mode: 'insensitive' } } },
        ],
      });
    }

    const whereClause: any = andConditions.length > 0 ? { AND: andConditions } : {};

    const mapReturnRow = (r: any) => {
      const reasonLower = (r.reason || '').toLowerCase();
      const noteLower = (r.customerNote || '').toLowerCase();
      const adminLower = (r.adminNote || '').toLowerCase();
      const isPos =
        r.order?.type === 'POS' ||
        r.order?.orderNumber?.startsWith('POS') ||
        r.rmaId?.startsWith('RET-POS') ||
        reasonLower.includes('pos');
      const isExchange =
        reasonLower.includes('exchange') ||
        noteLower.includes('exchange') ||
        reasonLower.includes('store_credit');

      return {
        id: r.id,
        rmaId: r.rmaId,
        orderId: r.order?.orderNumber || null,
        customer: r.customer
          ? `${r.customer.firstName || ''} ${r.customer.lastName || ''}`.trim() || r.customer.email || 'Customer'
          : 'Walk-in / POS Customer',
        date: r.createdAt.toISOString().split('T')[0],
        status: r.status,
        amount: r.refundAmount || 0,
        origin: isPos ? 'POS' : 'COURIER',
        type: isExchange ? 'EXCHANGE' : 'REFUND',
        reason: r.reason || r.adminNote || 'Return Request',
      };
    };

    const [total, returns, allForSummary] = await Promise.all([
      prisma.returnRequest.count({ where: whereClause }),
      prisma.returnRequest.findMany({
        where: whereClause,
        include: {
          customer: true,
          order: true,
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.returnRequest.findMany({
        include: {
          order: { select: { type: true, orderNumber: true } },
        },
      }),
    ]);

    const summaryMapped = allForSummary.map(mapReturnRow);
    const summary = {
      totalCount: summaryMapped.length,
      posCount: summaryMapped.filter((r) => r.origin === 'POS').length,
      courierCount: summaryMapped.filter((r) => r.origin === 'COURIER').length,
      exchangeCount: summaryMapped.filter((r) => r.type === 'EXCHANGE').length,
      refundCount: summaryMapped.filter((r) => r.type === 'REFUND').length,
      totalRefundAmount: summaryMapped
        .filter((r) => r.status === 'REFUNDED' || r.status === 'APPROVED' || r.status === 'COMPLETED' || r.status === 'RECEIVED')
        .reduce((acc, r) => acc + Math.abs(r.amount || 0), 0),
    };

    return {
      returns: returns.map(mapReturnRow),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      summary,
    };
  },

  getReturnById: async (id: string) => {
    const rma = await prisma.returnRequest.findUnique({
      where: { id },
      include: {
        customer: true,
        order: {
          include: {
            items: {
              include: {
                variant: {
                  include: {
                    product: true
                  }
                }
              }
            }
          }
        },
        items: {
          include: {
            orderItem: {
              include: {
                variant: {
                  include: {
                    product: true
                  }
                }
              }
            },
            variant: {
              include: {
                product: true
              }
            }
          }
        }
      }
    });

    if (!rma) throw new Error('Return not found');

    // Calculate Customer LTV
    const customerOrders = await prisma.order.findMany({
      where: { customerId: rma.customerId || '' },
      select: { total: true }
    });
    const ltv = customerOrders.reduce((sum, o) => sum + o.total, 0);

    return { ...rma, customerLtv: ltv };
  },

  updateReturnStatus: async (id: string, status: string, items?: any[]) => {
    // 1. Update overall status
    const updated = await prisma.returnRequest.update({
      where: { id },
      data: { status }
    });

    // 2. If it's the inspection step, update items
    if (items && items.length > 0) {
      for (const item of items) {
        await prisma.returnItem.update({
          where: { id: item.id },
          data: {
            condition: item.condition,
            inspectionStatus: item.inspectionStatus
          }
        });
        
        // If restockable, create inventory transaction
        if (item.inspectionStatus === 'RESTOCKABLE') {
          const retItem = await prisma.returnItem.findUnique({
            where: { id: item.id },
            include: { orderItem: true }
          });
          
          if (retItem) {
            const variantId = retItem.variantId || retItem.orderItem?.variantId;
            if (!variantId) continue;
            
            // Find default warehouse or online branch for return
            const branch = await prisma.branch.findFirst({
              where: { type: 'WAREHOUSE' }
            });
            
            if (branch) {
              await prisma.inventoryTransaction.create({
                data: {
                  variantId: variantId,
                  branchId: branch.id,
                  type: 'RETURN',
                  quantityChange: retItem.quantity,
                  reason: 'Customer Return RMA',
                  reference: updated.rmaId
                }
              });
              
              // Also update InventoryItem count
              const invItem = await prisma.inventoryItem.findUnique({
                where: { variantId_branchId: { variantId: variantId, branchId: branch.id } }
              });
              
              if (invItem) {
                await prisma.inventoryItem.update({
                  where: { id: invItem.id },
                  data: { quantity: { increment: retItem.quantity } }
                });
              } else {
                await prisma.inventoryItem.create({
                  data: {
                    variantId: variantId,
                    branchId: branch.id,
                    quantity: retItem.quantity
                  }
                });
              }
            }
          }
        }
      }
    }

    // 3. If refunded, enforce fiscal period open, update order status and create PaymentTransaction + GL reversal
    if (status === 'REFUNDED' && updated.orderId) {
      const existingOrder = await prisma.order.findUnique({ where: { id: updated.orderId } });
      if (existingOrder) {
        await FiscalPeriodService.assertDateOpen(existingOrder.tenantId, new Date());
      }
      const order = await prisma.order.update({
        where: { id: updated.orderId },
        data: { paymentStatus: 'REFUNDED' },
        include: { payments: true },
      });

      const refundAmt = updated.refundAmount > 0 ? updated.refundAmount : order.total;
      const hasRefundTx = order.payments.some(
        (p) => ['refunded', 'refund'].includes((p.status || '').toLowerCase()) || p.amount < 0
      );
      if (!hasRefundTx && refundAmt > 0) {
        await prisma.paymentTransaction.create({
          data: {
            orderId: order.id,
            customerId: order.customerId,
            gateway: order.paymentMethod || 'CASH',
            method: 'REFUND',
            amount: -Math.abs(refundAmt),
            status: 'Refunded',
          },
        }).catch(() => {});

        try {
          await AccountingPostingService.postOrderRefundJournal(
            order,
            refundAmt,
            order.paymentMethod || 'CASH',
            `RMA-${updated.rmaId}`
          );
        } catch (glErr) {
          if (glErr instanceof FiscalPeriodLockedError) throw glErr;
        }
      }
    }

    return updated;
  },

  processBulkManualReturns: async (branchId: string, items: { variantId: string, quantity: number, condition: string, notes?: string, unitPrice?: number }[]) => {
    return prisma.$transaction(async (tx) => {
      let totalRefundAmount = 0;

      for (const item of items) {
        const variant = await tx.productVariant.findUnique({
          where: { id: item.variantId },
          include: { product: true }
        });
        if (!variant) throw new Error(`Variant ${item.variantId} not found`);

        // Use provided unit price, or fall back to variant price
        const unitPrice = item.unitPrice ?? (variant as any).price ?? 0;
        totalRefundAmount += unitPrice * item.quantity;

        if (item.condition === 'GOOD') {
          await inventoryService.adjustStock({
            variantId: variant.id,
            branchId,
            type: 'RECEIVE',
            quantity: item.quantity,
            reason: item.notes || 'Manual Bulk Return - Restock',
            reference: 'MANUAL_RETURN'
          }, tx);
        } else if (item.condition === 'DAMAGED') {
          // Damaged goods: write off from inventory (deduct)
          await inventoryService.adjustStock({
            variantId: variant.id,
            branchId,
            type: 'DEDUCT',
            quantity: item.quantity,
            reason: item.notes || 'Damaged Write-Off',
            reference: 'MANUAL_RETURN_DAMAGED'
          }, tx);
        }
        // QUARANTINE condition: log only, no stock movement until inspected
      }

      const rmaId = `RMA-MANUAL-${Date.now()}`;
      const createdRma = await tx.returnRequest.create({
        data: {
          rmaId,
          status: items[0]?.notes?.includes('POS') ? 'REFUNDED' : 'RECEIVED',
          reason: items[0]?.notes || 'Manual Store Return',
          adminNote: 'Manual Bulk Return',
          refundAmount: totalRefundAmount, // Persist calculated amount
          items: {
            create: items.map(item => ({
              variantId: item.variantId,
              quantity: item.quantity,
              condition: item.condition,
              inspectionStatus: item.condition === 'DAMAGED' ? 'REJECTED' : 'APPROVED'
            }))
          }
        }
      });

      return { success: true, refundAmount: totalRefundAmount, returnRequest: createdRma };
    });
  },

  bulkUpdateReturns: async (resolutions: Record<string, { condition: string; action: string }>) => {
    const entries = Object.entries(resolutions || {});
    if (entries.length === 0) {
      throw new Error('No return resolutions provided');
    }

    const updated: any[] = [];
    for (const [id, res] of entries) {
      const rma = await prisma.returnRequest.findUnique({
        where: { id },
        include: { items: true, order: { include: { payments: true } } },
      });
      if (!rma) continue;

      const nextStatus = res.action === 'REJECT' ? 'REJECTED' : 'REFUNDED';
      const itemsPayload = rma.items.map((item) => ({
        id: item.id,
        condition: res.condition || 'RESTOCKABLE',
        inspectionStatus: res.condition === 'DAMAGED' ? 'DAMAGED' : 'RESTOCKABLE',
      }));

      const result = await returnService.updateReturnStatus(id, nextStatus, itemsPayload);
      if (res.action === 'APPROVE_STORE_CREDIT' && rma.refundAmount > 0) {
        const code = `VCH-${Math.round(rma.refundAmount)}-${Math.floor(1000 + Math.random() * 9000)}`;
        await prisma.exchangeVoucher.create({
          data: {
            code,
            value: rma.refundAmount,
            status: 'ACTIVE',
          },
        }).catch(() => {});
      }
      updated.push(result);
    }

    return { success: true, count: updated.length, updated };
  },
};
