import { Request, Response } from 'express';
import { NotificationService } from '../services/notification.service';
import { PlatformAlertService } from '../services/platform-alert.service';

export const getNotifications = async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 20;
    const notifications = await NotificationService.getInternalNotifications(limit);
    const unreadCount = await NotificationService.getUnreadCount();
    
    res.json({ notifications, unreadCount });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
};

export const markAsRead = async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const notification = await NotificationService.markAsRead(id);
    res.json(notification);
  } catch (error) {
    console.error('Error marking notification as read:', error);
    res.status(500).json({ error: 'Failed to mark notification as read' });
  }
};

export const markAllAsRead = async (req: Request, res: Response) => {
  try {
    await NotificationService.markAllAsRead();
    res.json({ success: true });
  } catch (error) {
    console.error('Error marking all notifications as read:', error);
    res.status(500).json({ error: 'Failed to mark all notifications as read' });
  }
};

export const getVapidPublicKey = async (_req: Request, res: Response) => {
  try {
    const publicKey = NotificationService.getVapidPublicKey();
    res.json({ success: true, data: { publicKey } });
  } catch (error) {
    console.error('Error reading VAPID public key:', error);
    res.status(500).json({ success: false, message: 'Failed to load VAPID public key' });
  }
};

export const subscribePush = async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const subscription = req.body;
    if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
      res.status(400).json({ success: false, message: 'Invalid Web Push subscription payload' });
      return;
    }
    const saved = await NotificationService.subscribePush(subscription, user?.userId);
    res.status(201).json({ success: true, data: saved });
  } catch (error: any) {
    console.error('Error subscribing Web Push:', error);
    res.status(500).json({ success: false, message: error?.message || 'Failed to subscribe push notifications' });
  }
};

export const unsubscribePush = async (req: Request, res: Response) => {
  try {
    const { endpoint } = req.body || {};
    const result = await NotificationService.unsubscribePush(endpoint);
    res.json({ success: true, data: result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error?.message || 'Failed to unsubscribe' });
  }
};

export const getPlatformAlertConfig = async (_req: Request, res: Response) => {
  try {
    const config = await PlatformAlertService.getMaskedConfig();
    res.json({ success: true, data: config });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error?.message || 'Failed to load platform alert settings' });
  }
};

export const updatePlatformAlertConfig = async (req: Request, res: Response) => {
  try {
    const updated = await PlatformAlertService.updateConfig(req.body || {});
    res.json({ success: true, message: 'Mobile alert settings saved', data: updated });
  } catch (error: any) {
    res.status(400).json({ success: false, message: error?.message || 'Failed to update alert settings' });
  }
};

export const sendTestPlatformAlert = async (_req: Request, res: Response) => {
  try {
    const result = await PlatformAlertService.dispatchAlert('TEST', {
      title: 'XONIT Platform Test Alert',
      body: 'Mobile alerts for Plan & Demo Requests and Support Tickets are active!',
      url: '/superadmin?tab=plan-requests',
    });
    res.json({ success: true, message: 'Test alert dispatched', data: result });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error?.message || 'Test alert failed' });
  }
};
