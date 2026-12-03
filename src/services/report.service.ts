import prisma from '../config/prisma';

export const reportService = {
  getSalesReport: async (startDate: Date, endDate: Date) => {
    // Fetch all orders within date range that are not cancelled
    const [orders, approvedReturns] = await Promise.all([
      prisma.order.findMany({
        where: {
          createdAt: {
            gte: startDate,
            lte: endDate,
          },
          status: {
            not: 'CANCELLED'
          }
        },
        select: {
          id: true,
          total: true,
          type: true,
          createdAt: true,
        }
      }),
      prisma.returnRequest.findMany({
        where: {
          createdAt: {
            gte: startDate,
            lte: endDate,
          },
          status: { in: ['APPROVED', 'COMPLETED', 'REFUNDED'] },
          order: {
            status: { not: 'CANCELLED' },
          },
        },
        select: {
          refundAmount: true,
          createdAt: true,
          order: { select: { type: true } },
        },
      }),
    ]);

    // Aggregate by Day (YYYY-MM-DD) deducting partial/approved refunds
    const dailyData: Record<string, { date: string; revenue: number; refunds: number; orders: number; ecommerceRevenue: number; posRevenue: number }> = {};

    orders.forEach(order => {
      const dateStr = order.createdAt.toISOString().split('T')[0] || 'unknown';
      if (!dailyData[dateStr]) {
        dailyData[dateStr] = { date: dateStr, revenue: 0, refunds: 0, orders: 0, ecommerceRevenue: 0, posRevenue: 0 };
      }

      dailyData[dateStr].revenue += order.total;
      dailyData[dateStr].orders += 1;

      if (order.type === 'ECOMMERCE') {
        dailyData[dateStr].ecommerceRevenue += order.total;
      } else {
        dailyData[dateStr].posRevenue += order.total;
      }
    });

    let totalRefunds = 0;
    approvedReturns.forEach((ret) => {
      const amt = Math.abs(ret.refundAmount || 0);
      totalRefunds += amt;
      const dateStr = ret.createdAt.toISOString().split('T')[0] || 'unknown';
      if (!dailyData[dateStr]) {
        dailyData[dateStr] = { date: dateStr, revenue: 0, refunds: 0, orders: 0, ecommerceRevenue: 0, posRevenue: 0 };
      }
      dailyData[dateStr].refunds += amt;
      dailyData[dateStr].revenue -= amt;
      if (ret.order?.type === 'ECOMMERCE') {
        dailyData[dateStr].ecommerceRevenue -= amt;
      } else {
        dailyData[dateStr].posRevenue -= amt;
      }
    });

    const grossRevenue = orders.reduce((sum, o) => sum + o.total, 0);
    const netRevenue = Math.max(0, grossRevenue - totalRefunds);

    const summary = {
      grossRevenue,
      totalRefunds,
      totalRevenue: netRevenue,
      totalOrders: orders.length,
      aov: orders.length > 0 ? (netRevenue / orders.length) : 0,
    };

    return {
      summary,
      dailyTrend: Object.values(dailyData).sort((a, b) => a.date.localeCompare(b.date)),
    };
  },

  getBranchReport: async (startDate: Date, endDate: Date) => {
    const [branches, branchReturns] = await Promise.all([
      prisma.branch.findMany({
        include: {
          orders: {
            where: {
              createdAt: {
                gte: startDate,
                lte: endDate,
              },
              status: {
                not: 'CANCELLED'
              }
            },
            select: {
              total: true
            }
          }
        }
      }),
      prisma.returnRequest.findMany({
        where: {
          createdAt: { gte: startDate, lte: endDate },
          status: { in: ['APPROVED', 'COMPLETED', 'REFUNDED'] },
          order: { status: { not: 'CANCELLED' }, branchId: { not: null } },
        },
        select: {
          refundAmount: true,
          order: { select: { branchId: true } },
        },
      }),
    ]);

    const refundByBranch = new Map<string, number>();
    for (const r of branchReturns) {
      const bId = r.order?.branchId;
      if (bId) {
        refundByBranch.set(bId, (refundByBranch.get(bId) || 0) + Math.abs(r.refundAmount || 0));
      }
    }

    return branches.map(branch => {
      const gross = branch.orders.reduce((sum, o) => sum + o.total, 0);
      const refunds = refundByBranch.get(branch.id) || 0;
      return {
        branchId: branch.id,
        branchName: branch.name,
        type: branch.type,
        grossRevenue: gross,
        refunds,
        revenue: Math.max(0, gross - refunds),
        orders: branch.orders.length
      };
    }).sort((a, b) => b.revenue - a.revenue);
  },

  getPaymentReport: async (startDate: Date, endDate: Date) => {
    const [orders, approvedReturns] = await Promise.all([
      prisma.order.findMany({
        where: {
          createdAt: {
            gte: startDate,
            lte: endDate,
          },
          status: {
            not: 'CANCELLED'
          },
          paymentMethod: {
            not: null
          }
        },
        select: {
          paymentMethod: true,
          total: true,
        }
      }),
      prisma.returnRequest.findMany({
        where: {
          createdAt: { gte: startDate, lte: endDate },
          status: { in: ['APPROVED', 'COMPLETED', 'REFUNDED'] },
          order: { status: { not: 'CANCELLED' }, paymentMethod: { not: null } },
        },
        select: {
          refundAmount: true,
          order: { select: { paymentMethod: true } },
        },
      }),
    ]);

    const paymentData: Record<string, { method: string; revenue: number; refunds: number; count: number }> = {};

    orders.forEach(order => {
      const method = order.paymentMethod || 'UNKNOWN';
      if (!paymentData[method]) {
        paymentData[method] = { method, revenue: 0, refunds: 0, count: 0 };
      }
      paymentData[method].revenue += order.total;
      paymentData[method].count += 1;
    });

    approvedReturns.forEach((ret) => {
      const method = ret.order?.paymentMethod || 'UNKNOWN';
      const amt = Math.abs(ret.refundAmount || 0);
      if (!paymentData[method]) {
        paymentData[method] = { method, revenue: 0, refunds: 0, count: 0 };
      }
      paymentData[method].refunds += amt;
      paymentData[method].revenue = Math.max(0, paymentData[method].revenue - amt);
    });

    return Object.values(paymentData).sort((a, b) => b.revenue - a.revenue);
  },

  getInventoryValuationReport: async () => {
    const inventoryItems = await prisma.inventoryItem.findMany({
      include: {
        branch: {
          select: { name: true, id: true }
        },
        variant: {
          select: { price: true, salePrice: true, product: { select: { name: true } }, name: true }
        }
      }
    });

    const branchValuation: Record<string, { branchId: string; branchName: string; totalItems: number; valuation: number }> = {};
    
    inventoryItems.forEach(item => {
      const bId = item.branch.id;
      if (!branchValuation[bId]) {
        branchValuation[bId] = { branchId: bId, branchName: item.branch.name, totalItems: 0, valuation: 0 };
      }
      
      const price = item.variant.salePrice ?? item.variant.price;
      branchValuation[bId].totalItems += item.quantity;
      branchValuation[bId].valuation += (item.quantity * price);
    });

    // Get low stock items
    const lowStockItems = inventoryItems.filter(item => item.quantity <= item.lowStockThreshold).map(item => ({
      branchName: item.branch.name,
      productName: `${item.variant.product.name} - ${item.variant.name}`,
      quantity: item.quantity,
      threshold: item.lowStockThreshold
    }));

    return {
      branchValuations: Object.values(branchValuation),
      lowStockItems,
      totalGlobalValuation: Object.values(branchValuation).reduce((sum, b) => sum + b.valuation, 0),
    };
  },

  getCustomerReport: async (startDate: Date, endDate: Date) => {
    return {
      totalNew: 0,
      registered: 0,
      guest: 0,
      topCustomers: []
    };
  },

  getPosReport: async (startDate: Date, endDate: Date) => {
    return {
      summary: {
        totalSessions: 0,
        totalVariance: 0,
        expectedTotal: 0,
        actualTotal: 0
      },
      terminals: []
    };
  },

  getPromotionsReport: async (startDate: Date, endDate: Date) => {
    return {
      vouchers: {
        issued: 0,
        used: 0,
        outstandingLiability: 0
      },
      coupons: {
        issued: 0,
        totalUsages: 0
      }
    };
  }
};
