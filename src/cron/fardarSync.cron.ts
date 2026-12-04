import cron from 'node-cron';
import prisma from '../config/prisma';
import { FardarService } from '../services/fardar.service';
import { orderService } from '../services/order.service';
import { logger } from '../utils/logger';
import { runWithCronLock } from '../utils/cron-lock.util';

// Run every 6 hours under Redis distributed cron lock
export const initFardarSync = () => {
  cron.schedule('0 */6 * * *', async () => {
    await runWithCronLock('fardar-status-sync', 15 * 60 * 1000, async () => {
      logger.info('[Cron] Starting Fardar status sync...');

      const dispatchedOrders = await prisma.order.findMany({
        where: {
          status: 'DISPATCHED',
          trackingNumber: {
            not: null,
          },
        },
      });

      logger.info(`[Cron] Found ${dispatchedOrders.length} dispatched orders to sync.`);

      for (const order of dispatchedOrders) {
        if (!order.trackingNumber) continue;

        try {
          const trackingDetails = await FardarService.trackShipment(order.trackingNumber);

          let newStatus = order.status;
          if (trackingDetails.status === 'DELIVERED') newStatus = 'DELIVERED';
          else if (trackingDetails.status === 'RETURNED') newStatus = 'CANCELLED';

          if (newStatus !== order.status) {
            logger.info(`[Cron] Updating order ${order.id} status to ${newStatus}`);
            await orderService.updateOrderStatus(order.id, newStatus);
          }
        } catch (e) {
          logger.error(`[Cron] Failed to sync order ${order.id} (${order.trackingNumber}):`, e);
        }
      }

      logger.info('[Cron] Fardar status sync completed.');
    });
  }, { timezone: 'UTC' });
};
