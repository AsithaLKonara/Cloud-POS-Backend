import axios from 'axios';
import webpush from 'web-push';
import prisma from '../config/prisma';
import { logger } from '../utils/logger';
import { NotificationService } from './notification.service';

export interface PlatformAlertConfig {
  webPushEnabled: boolean;
  telegramEnabled: boolean;
  telegramBotToken?: string;
  telegramChatId?: string;
  smsEnabled: boolean;
  adminPhone?: string;
  webhookEnabled: boolean;
  webhookUrl?: string;
  notifyPlanRequests: boolean;
  notifySupportTickets: boolean;
  notifyTicketReplies: boolean;
}

export type PlatformAlertEventType = 'PLAN_REQUEST' | 'SUPPORT_TICKET' | 'TICKET_REPLY' | 'TEST';

const CONFIG_KEY = 'PLATFORM_MOBILE_ALERT_CONFIG';

const DEFAULT_CONFIG: PlatformAlertConfig = {
  webPushEnabled: true,
  telegramEnabled: false,
  telegramBotToken: '',
  telegramChatId: '',
  smsEnabled: false,
  adminPhone: '+94770506722',
  webhookEnabled: false,
  webhookUrl: '',
  notifyPlanRequests: true,
  notifySupportTickets: true,
  notifyTicketReplies: true,
};

function maskSecret(val?: string): string {
  if (!val || val.length < 8) return val ? '••••••••' : '';
  return `${val.slice(0, 4)}••••••••${val.slice(-4)}`;
}

export class PlatformAlertService {
  static async getRawConfig(): Promise<PlatformAlertConfig> {
    try {
      const row = await (prisma as any).setting.findUnique({ where: { key: CONFIG_KEY } });
      if (row?.value) {
        return { ...DEFAULT_CONFIG, ...JSON.parse(row.value) };
      }
    } catch (err: any) {
      logger.warn(`[PlatformAlert] Failed to read config: ${err?.message}`);
    }
    return { ...DEFAULT_CONFIG };
  }

  static async getMaskedConfig() {
    const cfg = await this.getRawConfig();
    const adminIds = await this.getPlatformAdminUserIds();
    const subCount =
      adminIds.length > 0 && typeof (prisma as any).pushSubscription?.count === 'function'
        ? await (prisma as any).pushSubscription.count({ where: { userId: { in: adminIds } } })
        : 0;

    return {
      ...cfg,
      telegramBotToken: cfg.telegramBotToken ? maskSecret(cfg.telegramBotToken) : '',
      hasTelegramToken: Boolean(cfg.telegramBotToken),
      hasSmsGatewayKey: Boolean(process.env.SEND_LK_API_KEY),
      activeMobilePushDevices: subCount,
      vapidConfiguredInEnv: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
    };
  }

  static async updateConfig(patch: Partial<PlatformAlertConfig>) {
    const existing = await this.getRawConfig();
    const nextToken =
      patch.telegramBotToken && !patch.telegramBotToken.includes('••••')
        ? patch.telegramBotToken.trim()
        : patch.telegramBotToken === ''
          ? ''
          : existing.telegramBotToken || '';

    const updated: PlatformAlertConfig = {
      webPushEnabled: patch.webPushEnabled ?? existing.webPushEnabled,
      telegramEnabled: patch.telegramEnabled ?? existing.telegramEnabled,
      telegramBotToken: nextToken,
      telegramChatId:
        patch.telegramChatId !== undefined ? patch.telegramChatId.trim() : existing.telegramChatId,
      smsEnabled: patch.smsEnabled ?? existing.smsEnabled,
      adminPhone: patch.adminPhone !== undefined ? patch.adminPhone.trim() : existing.adminPhone,
      webhookEnabled: patch.webhookEnabled ?? existing.webhookEnabled,
      webhookUrl: patch.webhookUrl !== undefined ? patch.webhookUrl.trim() : existing.webhookUrl,
      notifyPlanRequests: patch.notifyPlanRequests ?? existing.notifyPlanRequests,
      notifySupportTickets: patch.notifySupportTickets ?? existing.notifySupportTickets,
      notifyTicketReplies: patch.notifyTicketReplies ?? existing.notifyTicketReplies,
    };

    await (prisma as any).setting.upsert({
      where: { key: CONFIG_KEY },
      update: { value: JSON.stringify(updated), group: 'platform_alerts' },
      create: {
        key: CONFIG_KEY,
        value: JSON.stringify(updated),
        type: 'json',
        group: 'platform_alerts',
        description: 'Platform SuperAdmin mobile notification channel configuration',
      },
    });

    return this.getMaskedConfig();
  }

  private static async getPlatformAdminUserIds(): Promise<string[]> {
    try {
      const users = await (prisma as any).user.findMany({
        where: {
          tenantId: null,
          status: 'ACTIVE',
          userRoles: {
            some: {
              role: {
                name: { in: ['SUPER_PLATFORM_ADMIN', 'PLATFORM_ADMIN', 'Super Admin', 'SUPER_ADMIN'] },
              },
            },
          },
        },
        select: { id: true },
      });
      return users.map((u: any) => u.id);
    } catch {
      return [];
    }
  }

  /**
   * Dispatches real-time mobile notifications across Web Push, Telegram, SMS, and Webhook.
   */
  static async dispatchAlert(
    eventType: PlatformAlertEventType,
    payload: {
      title: string;
      body: string;
      url?: string;
      metadata?: Record<string, any>;
    }
  ) {
    const cfg = await this.getRawConfig();

    if (eventType === 'PLAN_REQUEST' && !cfg.notifyPlanRequests) return { skipped: true };
    if (eventType === 'SUPPORT_TICKET' && !cfg.notifySupportTickets) return { skipped: true };
    if (eventType === 'TICKET_REPLY' && !cfg.notifyTicketReplies) return { skipped: true };

    const results: Record<string, any> = {};

    // 0. Internal Dashboard Notification (non-blocking)
    try {
      await NotificationService.createInternal(
        payload.title,
        payload.body,
        eventType,
        payload.url || '/superadmin'
      );
    } catch {
      // Ignore if notification model unavailable in unit mocks
    }

    // 1. PWA Mobile & Browser Web Push
    if (cfg.webPushEnabled) {
      try {
        const adminIds = await this.getPlatformAdminUserIds();
        const subscriptions =
          adminIds.length > 0 && typeof (prisma as any).pushSubscription?.findMany === 'function'
            ? await (prisma as any).pushSubscription.findMany({ where: { userId: { in: adminIds } } })
            : [];

        const pushPayload = JSON.stringify({
          title: payload.title,
          body: payload.body,
          url: payload.url || '/superadmin',
          icon: '/favicon.png',
          badge: '/favicon.png',
          tag: `xonit-${eventType.toLowerCase()}`,
        });

        let sent = 0;
        let failed = 0;
        await Promise.allSettled(
          subscriptions.map(async (sub: any) => {
            try {
              await webpush.sendNotification(
                { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                pushPayload
              );
              sent++;
            } catch (err: any) {
              failed++;
              if (err?.statusCode === 410 || err?.statusCode === 404) {
                await (prisma as any).pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
              }
            }
          })
        );
        results.webPush = { sent, failed, devices: subscriptions.length };
      } catch (err: any) {
        results.webPush = { error: err?.message };
      }
    }

    // 2. Telegram Bot Instant Mobile Notification
    if (cfg.telegramEnabled && cfg.telegramBotToken && cfg.telegramChatId) {
      try {
        const siteBase = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'https://erp.xonitspace.com';
        const fullLink = `${siteBase}${payload.url || '/superadmin'}`;
        const text = `*${payload.title}*\n${payload.body}\n\nOpen: ${fullLink}`;
        await axios.post(
          `https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`,
          {
            chat_id: cfg.telegramChatId,
            text,
            parse_mode: 'Markdown',
            disable_web_page_preview: true,
          },
          { timeout: 8000 }
        );
        results.telegram = { sent: true };
      } catch (err: any) {
        results.telegram = { error: err?.response?.data?.description || err?.message };
      }
    }

    // 3. SMS Notification (Send.lk when SEND_LK_API_KEY is configured)
    if (cfg.smsEnabled && cfg.adminPhone && process.env.SEND_LK_API_KEY) {
      try {
        const cleanPhone = cfg.adminPhone.replace(/[^\d+]/g, '');
        const smsText = `${payload.title}: ${payload.body}`.slice(0, 300);
        await NotificationService.sendBulkSms([cleanPhone], smsText);
        results.sms = { sent: true, to: cleanPhone };
      } catch (err: any) {
        results.sms = { error: err?.message };
      }
    }

    // 4. Webhook Notification (Slack / Discord / n8n / WhatsApp Automation)
    if (cfg.webhookEnabled && cfg.webhookUrl) {
      try {
        await axios.post(
          cfg.webhookUrl,
          {
            event: eventType,
            title: payload.title,
            body: payload.body,
            text: `*${payload.title}*\n${payload.body}`,
            url: payload.url || '/superadmin',
            metadata: payload.metadata || {},
            timestamp: new Date().toISOString(),
          },
          { timeout: 8000 }
        );
        results.webhook = { sent: true };
      } catch (err: any) {
        results.webhook = { error: err?.message };
      }
    }

    logger.info(`[PlatformAlert] Dispatched ${eventType}: ${JSON.stringify(results)}`);
    return results;
  }
}
