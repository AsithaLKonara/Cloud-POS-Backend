import nodemailer, { Transporter } from 'nodemailer';
import { logger } from '../utils/logger';

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface SendEmailResult {
  sent: boolean;
  provider: 'resend' | 'smtp' | 'none';
  messageId?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class EmailService {
  private static transporter: Transporter | null = null;
  private static transporterKey: string = '';

  private static getFromAddress(): string {
    return (
      process.env.EMAIL_FROM ||
      process.env.SMTP_FROM ||
      process.env.SMTP_USER ||
      'XONIT Enterprise <no-reply@xonitspace.com>'
    );
  }

  private static getSmtpTransporter(): Transporter | null {
    const host = process.env.SMTP_HOST?.trim();
    if (!host) return null;

    const port = parseInt(process.env.SMTP_PORT || '587', 10);
    const secure = process.env.SMTP_SECURE === 'true' || port === 465;
    const user = process.env.SMTP_USER?.trim() || '';
    const pass = process.env.SMTP_PASS || '';
    const cacheKey = `${host}:${port}:${secure}:${user}`;

    if (!this.transporter || this.transporterKey !== cacheKey) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: user ? { user, pass } : undefined,
      });
      this.transporterKey = cacheKey;
    }

    return this.transporter;
  }

  /**
   * Sends a transactional email using Resend HTTP API or SMTP (Nodemailer).
   */
  static async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    const from = this.getFromAddress();
    const resendApiKey = process.env.RESEND_API_KEY?.trim();

    // 1. Prefer Resend HTTP API if configured
    if (resendApiKey) {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from,
            to: [input.to],
            subject: input.subject,
            html: input.html,
            text: input.text,
          }),
        });

        const body: any = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(body?.message || `Resend API error (${response.status})`);
        }

        logger.info(`[EmailService] Sent email via Resend to [${input.to}] (id=${body?.id || 'n/a'})`);
        return { sent: true, provider: 'resend', messageId: body?.id };
      } catch (err: any) {
        logger.error('[EmailService] Resend delivery failed', { to: input.to, error: err?.message });
        throw err;
      }
    }

    // 2. Fallback to SMTP via Nodemailer
    const transporter = this.getSmtpTransporter();
    if (transporter) {
      try {
        const info = await transporter.sendMail({
          from,
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
        });
        logger.info(`[EmailService] Sent email via SMTP to [${input.to}] (id=${info.messageId})`);
        return { sent: true, provider: 'smtp', messageId: info.messageId };
      } catch (err: any) {
        logger.error('[EmailService] SMTP delivery failed', { to: input.to, error: err?.message });
        throw err;
      }
    }

    // 3. No transport configured
    if (process.env.NODE_ENV === 'production') {
      logger.error('[EmailService] CRITICAL: Neither RESEND_API_KEY nor SMTP_HOST is configured in production.');
    } else {
      logger.warn(`[EmailService] No email transport configured; skipped delivery for [${input.to}] (${input.subject})`);
    }
    return { sent: false, provider: 'none' };
  }

  /**
   * Dispatches a 6-digit password reset verification code to the user's email.
   */
  static async sendPasswordResetOtp(params: {
    to: string;
    name?: string | null;
    otp: string;
    expiresMinutes?: number;
  }): Promise<SendEmailResult> {
    const safeName = escapeHtml((params.name || 'Team Member').trim());
    const safeOtp = escapeHtml(params.otp);
    const expires = params.expiresMinutes ?? 15;

    const subject = 'XONIT Password Reset Verification Code';
    const text = [
      `Hello ${params.name || 'Team Member'},`,
      '',
      `Your 6-digit XONIT password reset verification code is: ${params.otp}`,
      `This code will expire in ${expires} minutes.`,
      '',
      'If you did not request a password reset, you can safely ignore this email.',
    ].join('\n');

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; background: #0B100F; color: #F4F5F1; padding: 32px; border-radius: 16px; border: 1px solid #26322C;">
        <div style="font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: #00C987; font-weight: 700; margin-bottom: 12px;">
          XONIT Security
        </div>
        <h1 style="font-size: 22px; margin: 0 0 12px 0; color: #F4F5F1;">Password Reset Verification</h1>
        <p style="font-size: 14px; line-height: 1.6; color: #A5B1AA; margin: 0 0 24px 0;">
          Hello ${safeName}, use the verification code below to reset your password. This code expires in <strong style="color: #F4F5F1;">${expires} minutes</strong>.
        </p>
        <div style="background: #11211B; border: 1px solid #00C987; border-radius: 12px; padding: 18px; text-align: center; margin-bottom: 24px;">
          <div style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 32px; font-weight: 800; letter-spacing: 0.25em; color: #00C987;">
            ${safeOtp}
          </div>
        </div>
        <p style="font-size: 12px; line-height: 1.5; color: #A5B1AA; margin: 0;">
          If you did not request this password reset, no action is needed and your account remains secure.
        </p>
      </div>
    `;

    return this.sendEmail({
      to: params.to,
      subject,
      html,
      text,
    });
  }
}
