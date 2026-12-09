import { Router } from 'express';
import {
  getNotifications,
  markAsRead,
  markAllAsRead,
  getVapidPublicKey,
  subscribePush,
  unsubscribePush,
  getPlatformAlertConfig,
  updatePlatformAlertConfig,
  sendTestPlatformAlert,
} from '../controllers/notification.controller';
import { authenticateJWT, requirePlatformAdmin, requireRole } from '../middlewares/auth.middleware';

const router = Router();

router.use(authenticateJWT);

// Web Push Registration (authenticated users / platform operators)
router.get('/push/vapid-key', getVapidPublicKey);
router.post('/push/subscribe', subscribePush);
router.post('/push/unsubscribe', unsubscribePush);

// Platform SuperAdmin Mobile Alert Settings & Test
router.get('/platform-alerts/config', requirePlatformAdmin, getPlatformAlertConfig);
router.put('/platform-alerts/config', requirePlatformAdmin, updatePlatformAlertConfig);
router.post('/platform-alerts/test', requirePlatformAdmin, sendTestPlatformAlert);

// Internal Dashboard Notifications
router.get('/', requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SUPER_PLATFORM_ADMIN', 'PLATFORM_ADMIN'), getNotifications);
router.put('/read-all', requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SUPER_PLATFORM_ADMIN', 'PLATFORM_ADMIN'), markAllAsRead);
router.put('/:id/read', requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SUPER_PLATFORM_ADMIN', 'PLATFORM_ADMIN'), markAsRead);

export default router;
