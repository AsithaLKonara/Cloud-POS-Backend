import cron from 'node-cron';
import { auditDigestService } from '../services/auditDigest.service';
import { dbBackupService } from './dbBackup';
import { SubscriptionService } from '../services/subscription.service';
import { WhatsAppCampaignEngineService } from '../services/whatsapp-campaign-engine.service';
import { logger } from '../utils/logger';
import { runWithCronLock } from '../utils/cron-lock.util';

const PENTEST_REMINDER_MESSAGE = [
  '🔴 *Quarterly Penetration Test Reminder*',
  '',
  'A scheduled penetration test is due in 7 days.',
  '',
  '*Pre-test checklist:*',
  '• Notify hosting provider (CloudFlare, AWS) to whitelist pentest IP',
  '• Create isolated pentest user accounts (`pentest@laural.com`)',
  '• Take a full database snapshot before testing begins',
  '• Review `PenetrationTestSchedule.md` for full scope & checklist',
  '• Confirm `SLACK_WEBHOOK_URL` is active for real-time alerts during test',
  '',
  'See: `PenetrationTestSchedule.md` for the full scope and test checklist.',
].join('\n');

async function sendPentestReminder() {
  const webhookUrl = process.env.SLACK_WEBHOOK_URL;
  if (!webhookUrl) {
    logger.warn('[Scheduler] SLACK_WEBHOOK_URL not configured — pentest reminder not sent');
    return;
  }
  await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: PENTEST_REMINDER_MESSAGE }),
  });
  logger.info('[Scheduler] Quarterly pentest reminder sent to Slack');
}

/**
 * Registers all recurring background jobs under distributed Redis locks.
 * Call once on server startup from index.ts (guarded by isPrimarySchedulerWorker).
 */
export function registerScheduledJobs() {
  // Weekly security audit digest — every Monday at 08:00 UTC
  cron.schedule('0 8 * * 1', async () => {
    await runWithCronLock('weekly-audit-digest', 15 * 60 * 1000, async () => {
      logger.info('[Scheduler] Running weekly security audit log digest...');
      await auditDigestService.generateWeeklyDigest();
    });
  }, { timezone: 'UTC' });

  // Quarterly pentest reminders — 7 days before each scheduled test window
  const pentestCrons = [
    '0 8 30 12 *',  // Dec 30 — Q1 reminder
    '0 8 31 3  *',  // Mar 31 — Q2 reminder
    '0 8 30 6  *',  // Jun 30 — Q3 reminder
    '0 8 30 9  *',  // Sep 30 — Q4 reminder
  ];

  for (const expression of pentestCrons) {
    cron.schedule(expression.trim(), async () => {
      await runWithCronLock('quarterly-pentest-reminder', 5 * 60 * 1000, sendPentestReminder);
    }, { timezone: 'UTC' });
  }

  // Daily Encrypted Database Backup at 02:00 UTC
  cron.schedule('0 2 * * *', async () => {
    await runWithCronLock('daily-db-backup', 30 * 60 * 1000, async () => {
      logger.info('[Scheduler] Running daily encrypted database backup...');
      await dbBackupService.runEncryptedBackup();
    });
  }, { timezone: 'UTC' });

  // Daily Automated SaaS Dunning & Grace Period Check at 04:00 UTC
  cron.schedule('0 4 * * *', async () => {
    await runWithCronLock('daily-saas-dunning', 15 * 60 * 1000, async () => {
      logger.info('[Scheduler] Running daily SaaS dunning & subscription grace period audit...');
      const result = await SubscriptionService.runDunningCheck();
      logger.info(
        `[Scheduler] Dunning check completed: ${result.processedCount} tenants checked, ${result.suspended.length} suspended, ${result.inGracePeriod.length} in grace period.`
      );
    });
  }, { timezone: 'UTC' });

  // WhatsApp Autonomous Cart Recovery — Every 2 hours
  cron.schedule('0 */2 * * *', async () => {
    await runWithCronLock('wa-cart-recovery', 20 * 60 * 1000, async () => {
      logger.info('[Scheduler] Running WhatsApp Cart Abandonment Recovery Scan...');
      await WhatsAppCampaignEngineService.runCartAbandonmentRecovery();
    });
  }, { timezone: 'UTC' });

  // WhatsApp Proactive Replenishment & AR Overdue Dunning — Daily at 09:00 UTC
  cron.schedule('0 9 * * *', async () => {
    await runWithCronLock('wa-reorder-dunning', 20 * 60 * 1000, async () => {
      logger.info('[Scheduler] Running WhatsApp Proactive Replenishment & AR Dunning...');
      await WhatsAppCampaignEngineService.runPredictiveReplenishment();
      await WhatsAppCampaignEngineService.runSmartArDunning();
    });
  }, { timezone: 'UTC' });

  logger.info('[Scheduler] Registered singleton jobs: [weekly-audit-digest], [quarterly-pentest-reminder], [daily-db-backup], [daily-saas-dunning], [wa-cart-recovery], [wa-reorder-dunning]');
}
