import crypto from 'crypto';
import prisma from '../config/prisma';
import { logger } from '../utils/logger';
import { PlatformAlertService } from './platform-alert.service';

export type BillingCycle = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
export type BillingProvider = 'PAYHERE' | 'STRIPE';

export interface SaasInvoiceRecord {
  id: string;
  invoiceNumber: string;
  planKey: string;
  planName: string;
  billingCycle: BillingCycle;
  subtotalLkr: number;
  taxRate: number;
  taxAmountLkr: number;
  taxLabel: string;
  amountLkr: number;
  currency: 'LKR';
  paymentReference: string;
  gatewayProvider?: string;
  status: 'PAID' | 'PENDING_PAYMENT' | 'FAILED';
  failureReason?: string;
  issuedAt: string;
  paidAt?: string;
  periodStart: string;
  periodEnd: string;
}

export function calculateCyclePricing(
  plan: PlanConfig,
  cycle: BillingCycle,
  customMonthlyPriceLkr?: number
): { durationDays: number; subtotalLkr: number } {
  let durationDays = 30;
  let subtotalLkr = plan.monthlyLkr;

  if (customMonthlyPriceLkr) {
    if (cycle === 'QUARTERLY') {
      durationDays = 90;
      subtotalLkr = Math.round(customMonthlyPriceLkr * 3 * 0.9);
    } else if (cycle === 'ANNUAL') {
      durationDays = 365;
      subtotalLkr = Math.round(customMonthlyPriceLkr * 12 * 0.8);
    } else {
      durationDays = 30;
      subtotalLkr = customMonthlyPriceLkr;
    }
  } else if (cycle === 'QUARTERLY') {
    durationDays = 90;
    subtotalLkr = plan.quarterlyLkr;
  } else if (cycle === 'ANNUAL') {
    durationDays = 365;
    subtotalLkr = plan.annualLkr;
  }

  return { durationDays, subtotalLkr };
}

export function calculateSaasInvoiceTotals(subtotalLkr: number, explicitTaxRate?: number) {
  const defaultRate = Number(process.env.SAAS_VAT_RATE ?? 0);
  const safeRate =
    typeof explicitTaxRate === 'number' && !isNaN(explicitTaxRate)
      ? Math.max(0, explicitTaxRate)
      : !isNaN(defaultRate)
        ? Math.max(0, defaultRate)
        : 0;
  const taxAmountLkr = Math.round((subtotalLkr * safeRate) / 100);
  const amountLkr = subtotalLkr + taxAmountLkr;

  return {
    subtotalLkr,
    taxRate: safeRate,
    taxAmountLkr,
    amountLkr,
    taxLabel: 'VAT/SSCL',
  };
}

function timingSafeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyPayHereSubscriptionSignature(payload: Record<string, any>, merchantSecret: string): boolean {
  const merchantId = String(payload.merchant_id || '');
  const orderId = String(payload.order_id || '');
  const payhereAmount = String(payload.payhere_amount || '');
  const payhereCurrency = String(payload.payhere_currency || 'LKR');
  const statusCode = String(payload.status_code || '');
  const receivedSig = String(payload.md5sig || '').toUpperCase();

  if (!merchantId || !orderId || !payhereAmount || !statusCode || !receivedSig || !merchantSecret) {
    return false;
  }

  const secretMd5 = crypto.createHash('md5').update(merchantSecret).digest('hex').toUpperCase();
  const expectedSig = crypto
    .createHash('md5')
    .update(`${merchantId}${orderId}${payhereAmount}${payhereCurrency}${statusCode}${secretMd5}`)
    .digest('hex')
    .toUpperCase();

  return timingSafeHexEquals(expectedSig, receivedSig);
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  toleranceSeconds = 300
): boolean {
  if (!rawBody || !signatureHeader || !webhookSecret) return false;

  const parts = signatureHeader.split(',').reduce((acc: Record<string, string[]>, part) => {
    const [k, v] = part.trim().split('=');
    if (k && v) {
      acc[k] = acc[k] || [];
      acc[k].push(v);
    }
    return acc;
  }, {});

  const timestampStr = parts['t']?.[0];
  const v1Sigs = parts['v1'] || [];
  if (!timestampStr || v1Sigs.length === 0) return false;

  const timestampSec = Number(timestampStr);
  if (!Number.isFinite(timestampSec)) return false;

  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - timestampSec);
  if (ageSec > toleranceSeconds) return false;

  const expectedHmac = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestampStr}.${rawBody}`)
    .digest('hex');

  return v1Sigs.some((sig) => timingSafeHexEquals(expectedHmac, sig));
}

export interface PlanConfig {
  key: string;
  name: string;
  badge?: string;
  description?: string;
  monthlyLkr: number;
  quarterlyLkr: number; // 10% discount
  annualLkr: number; // 20% discount
  maxBranches: number;
  maxUsers: number;
  trialDays: number;
  features: string[];
  isPopular?: boolean;
  isActive?: boolean;
  color?: string; // 'blue' | 'emerald' | 'purple' | 'amber' | 'rose' | 'cyan'
  subscriberCount?: number;
  totalMrrLkr?: number;
  createdAt?: string;
  updatedAt?: string;
}

export const DEFAULT_PLANS: Record<string, PlanConfig> = {
  POS_ESSENTIAL: {
    key: 'POS_ESSENTIAL',
    name: 'POS Essential',
    badge: 'Essential POS',
    description: 'Perfect for small shops and individual retail businesses.',
    monthlyLkr: 2490,
    quarterlyLkr: 6723, // 10% off
    annualLkr: 23904, // 20% off
    maxBranches: 1,
    maxUsers: 2,
    trialDays: 14,
    features: [
      '1 Branch',
      '1–2 Users',
      'Smart POS & Billing',
      'Basic Inventory Management',
      'Sales Reports',
      'Receipt Printing',
    ],
    isActive: true,
    color: 'blue',
  },
  STARTER: {
    key: 'STARTER',
    name: 'Starter Business',
    badge: 'Single Outlet',
    description: 'Perfect for businesses ready to move beyond basic billing.',
    monthlyLkr: 4500,
    quarterlyLkr: 12150, // 10% off
    annualLkr: 43200, // 20% off
    maxBranches: 1,
    maxUsers: 2,
    trialDays: 14,
    features: [
      '1 Branch',
      '2 Users',
      'Complete POS Management',
      'Inventory & Purchasing',
      'Accounting Fundamentals',
      'Customer Management',
    ],
    isActive: true,
    color: 'amber',
  },
  GROWTH: {
    key: 'GROWTH',
    name: 'Growth Store',
    badge: 'Most Popular',
    description: 'Perfect for growing businesses and multi-branch operations.',
    monthlyLkr: 9500,
    quarterlyLkr: 25650, // 10% off
    annualLkr: 91200, // 20% off
    maxBranches: 3,
    maxUsers: 10,
    trialDays: 14,
    features: [
      'Up to 3 Branches',
      '10 Users',
      'Advanced Inventory & Accounting',
      'Restaurant KOT & Split Billing',
      'Credit Ledger',
      'Payment Gateway Integrations',
      'Multi-Branch Management',
    ],
    isPopular: true,
    isActive: true,
    color: 'emerald',
  },
  ENTERPRISE: {
    key: 'ENTERPRISE',
    name: 'Enterprise Platform',
    badge: 'Unlimited Scale',
    description: 'Advanced Business Operations for high-throughput multi-branch retail, wholesale, and omnichannel networks.',
    monthlyLkr: 18500,
    quarterlyLkr: 49950, // 10% off
    annualLkr: 177600, // 20% off
    maxBranches: 100,
    maxUsers: 500,
    trialDays: 14,
    features: [
      'Unlimited Branches',
      'Scalable User Management',
      'Advanced ERP & Accounting',
      'Batch & Expiry Tracking',
      'Headless Web APIs & Webhooks',
      'Courier Integrations',
      'Priority Support SLA',
      'Advanced Business Operations',
    ],
    isActive: true,
    color: 'purple',
  },
};

export class SubscriptionService {
  /**
   * Retrieves all subscription plans with dynamic Super Admin overrides if present,
   * injecting live subscriber counts and calculated MRR per tier.
   */
  static async getPlans(): Promise<PlanConfig[]> {
    let plansMap: Record<string, PlanConfig> = { ...DEFAULT_PLANS };

    try {
      const setting = await prisma.setting.findFirst({
        where: { key: { in: ['saas_subscription_plans', 'XONIT_SUBSCRIPTION_PLANS'] } },
      });

      if (setting && setting.value) {
        const customPlans = JSON.parse(setting.value);
        if (customPlans && typeof customPlans === 'object') {
          plansMap = { ...DEFAULT_PLANS, ...customPlans };
        }
      }
    } catch (err: any) {
      logger.warn(`Could not load custom plan settings: ${err.message}`);
    }

    // Query active tenant distribution to inject subscriber metrics
    try {
      const tenants = await (prisma as any).tenant.findMany({
        where: { status: { in: ['ACTIVE', 'TRIAL'] } },
        select: { subscriptionTier: true, status: true },
      });

      const counts: Record<string, number> = {};
      for (const t of tenants) {
        const tier = (t.subscriptionTier || 'STARTER').toUpperCase();
        counts[tier] = (counts[tier] || 0) + 1;
      }

      return Object.values(plansMap).map((plan) => {
        const subs = counts[plan.key] || 0;
        return {
          ...plan,
          subscriberCount: subs,
          totalMrrLkr: subs * (plan.monthlyLkr || 0),
          isActive: plan.isActive !== false,
        };
      });
    } catch (e) {
      return Object.values(plansMap);
    }
  }

  /**
   * Super Admin: Create a brand new subscription package.
   */
  static async createPlan(data: Partial<PlanConfig>): Promise<PlanConfig> {
    if (!data.name || typeof data.name !== 'string') {
      throw new Error('Package name is required.');
    }

    const monthlyLkr = Number(data.monthlyLkr);
    if (isNaN(monthlyLkr) || monthlyLkr <= 0) {
      throw new Error('A valid positive monthly price in LKR is required.');
    }

    // Generate or format uppercase key
    const rawKey = data.key || data.name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const key = rawKey.toUpperCase().trim();

    const existingPlans = await this.getPlans();
    if (existingPlans.some((p) => p.key === key)) {
      throw new Error(`A package with key "${key}" already exists.`);
    }

    const quarterlyLkr = data.quarterlyLkr || Math.round(monthlyLkr * 3 * 0.9);
    const annualLkr = data.annualLkr || Math.round(monthlyLkr * 12 * 0.8);

    const newPlan: PlanConfig = {
      key,
      name: data.name.trim(),
      badge: data.badge?.trim() || undefined,
      description: data.description?.trim() || undefined,
      monthlyLkr,
      quarterlyLkr,
      annualLkr,
      maxBranches: typeof data.maxBranches === 'number' ? data.maxBranches : 1,
      maxUsers: typeof data.maxUsers === 'number' ? data.maxUsers : 5,
      trialDays: typeof data.trialDays === 'number' ? data.trialDays : 14,
      features: Array.isArray(data.features) && data.features.length > 0
        ? data.features.filter((f) => typeof f === 'string' && f.trim().length > 0)
        : ['Modular Universal POS', 'Thermal Receipts', 'Inventory Tracking'],
      isPopular: Boolean(data.isPopular),
      isActive: data.isActive !== false,
      color: data.color || 'blue',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const planMap: Record<string, PlanConfig> = {};
    for (const p of existingPlans) {
      planMap[p.key] = p;
    }
    planMap[key] = newPlan;

    // Persist to database setting
    await prisma.setting.upsert({
      where: { key: 'saas_subscription_plans' },
      create: {
        key: 'saas_subscription_plans',
        value: JSON.stringify(planMap),
        type: 'json',
        group: 'billing',
        isPublic: true,
      },
      update: {
        value: JSON.stringify(planMap),
      },
    });

    // Sync legacy key
    await prisma.setting.upsert({
      where: { key: 'XONIT_SUBSCRIPTION_PLANS' },
      create: {
        key: 'XONIT_SUBSCRIPTION_PLANS',
        value: JSON.stringify(planMap),
        type: 'json',
        group: 'billing',
        isPublic: true,
      },
      update: {
        value: JSON.stringify(planMap),
      },
    }).catch(() => {});

    logger.info(`Super Admin created new subscription package [${key}] - Rs. ${monthlyLkr}/mo`);
    return newPlan;
  }

  /**
   * Super Admin: Update full configuration, quotas, pricing, or features for any plan.
   */
  static async updatePlanPricing(planKey: string, updates: Partial<PlanConfig>): Promise<PlanConfig> {
    const key = planKey.toUpperCase();
    const plans = await this.getPlans();
    const planMap: Record<string, PlanConfig> = {};
    for (const p of plans) {
      planMap[p.key] = p;
    }

    if (!planMap[key]) {
      throw new Error(`Plan with key "${planKey}" does not exist.`);
    }

    const current = planMap[key]!;
    const monthlyLkr = updates.monthlyLkr !== undefined ? Number(updates.monthlyLkr) : current.monthlyLkr;
    const quarterlyLkr = updates.quarterlyLkr !== undefined
      ? Number(updates.quarterlyLkr)
      : (updates.monthlyLkr ? Math.round(monthlyLkr * 3 * 0.9) : current.quarterlyLkr);
    const annualLkr = updates.annualLkr !== undefined
      ? Number(updates.annualLkr)
      : (updates.monthlyLkr ? Math.round(monthlyLkr * 12 * 0.8) : current.annualLkr);

    const updatedPlan: PlanConfig = {
      ...current,
      name: updates.name ? updates.name.trim() : current.name,
      badge: updates.badge !== undefined ? (updates.badge?.trim() || undefined) : current.badge,
      description: updates.description !== undefined ? (updates.description?.trim() || undefined) : current.description,
      monthlyLkr,
      quarterlyLkr,
      annualLkr,
      maxBranches: typeof updates.maxBranches === 'number' ? updates.maxBranches : current.maxBranches,
      maxUsers: typeof updates.maxUsers === 'number' ? updates.maxUsers : current.maxUsers,
      trialDays: typeof updates.trialDays === 'number' ? updates.trialDays : current.trialDays,
      features: Array.isArray(updates.features) ? updates.features.filter(Boolean) : current.features,
      isPopular: updates.isPopular !== undefined ? Boolean(updates.isPopular) : current.isPopular,
      isActive: updates.isActive !== undefined ? Boolean(updates.isActive) : current.isActive !== false,
      color: updates.color || current.color || 'blue',
      updatedAt: new Date().toISOString(),
      key, // preserve key
    };

    planMap[key] = updatedPlan;

    // Persist to database setting
    await prisma.setting.upsert({
      where: { key: 'saas_subscription_plans' },
      create: {
        key: 'saas_subscription_plans',
        value: JSON.stringify(planMap),
        type: 'json',
        group: 'billing',
        isPublic: true,
      },
      update: {
        value: JSON.stringify(planMap),
      },
    });

    await prisma.setting.upsert({
      where: { key: 'XONIT_SUBSCRIPTION_PLANS' },
      create: {
        key: 'XONIT_SUBSCRIPTION_PLANS',
        value: JSON.stringify(planMap),
        type: 'json',
        group: 'billing',
        isPublic: true,
      },
      update: {
        value: JSON.stringify(planMap),
      },
    }).catch(() => {});

    logger.info(`Super Admin updated package [${key}]`);
    return updatedPlan;
  }

  /**
   * Super Admin: Delete or soft-archive a subscription package.
   */
  static async deletePlan(planKey: string): Promise<{ deleted: boolean; archived: boolean; message: string }> {
    const key = planKey.toUpperCase();
    const plans = await this.getPlans();
    const planMap: Record<string, PlanConfig> = {};
    for (const p of plans) {
      planMap[p.key] = p;
    }

    if (!planMap[key]) {
      throw new Error(`Plan with key "${planKey}" does not exist.`);
    }

    // Check if tenants are currently assigned to this tier
    const activeSubscribers = await (prisma as any).tenant.count({
      where: { subscriptionTier: key },
    });

    if (activeSubscribers > 0) {
      // Soft-archive: Mark inactive to preserve existing tenant access while hiding from new signups
      planMap[key] = {
        ...planMap[key]!,
        isActive: false,
        updatedAt: new Date().toISOString(),
      };

      await prisma.setting.upsert({
        where: { key: 'saas_subscription_plans' },
        create: { key: 'saas_subscription_plans', value: JSON.stringify(planMap), type: 'json' },
        update: { value: JSON.stringify(planMap) },
      });

      return {
        deleted: false,
        archived: true,
        message: `Package "${key}" has ${activeSubscribers} active tenant(s). It has been archived and hidden rather than permanently deleted.`,
      };
    }

    // No active tenants: Safe to remove
    delete planMap[key];

    await prisma.setting.upsert({
      where: { key: 'saas_subscription_plans' },
      create: { key: 'saas_subscription_plans', value: JSON.stringify(planMap), type: 'json' },
      update: { value: JSON.stringify(planMap) },
    });

    await prisma.setting.upsert({
      where: { key: 'XONIT_SUBSCRIPTION_PLANS' },
      create: { key: 'XONIT_SUBSCRIPTION_PLANS', value: JSON.stringify(planMap), type: 'json' },
      update: { value: JSON.stringify(planMap) },
    }).catch(() => {});

    logger.info(`Super Admin deleted package [${key}]`);
    return {
      deleted: true,
      archived: false,
      message: `Package "${key}" has been permanently removed.`,
    };
  }

  /**
   * Activates a 14-day full access free trial for a tenant.
   */
  static async start14DayTrial(tenantId: string) {
    const tenant = await (prisma as any).tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new Error(`Tenant with ID ${tenantId} not found.`);

    const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const existingSettings = (tenant.settings as Record<string, any>) || {};

    const updatedSettings = {
      ...existingSettings,
      trialStartedAt: new Date().toISOString(),
      trialEndsAt: trialEndsAt.toISOString(),
    };

    const updated = await (prisma as any).tenant.update({
      where: { id: tenantId },
      data: {
        status: 'TRIAL',
        subscriptionTier: 'STARTER',
        maxBranches: 1,
        maxUsers: 2,
        settings: updatedSettings,
      },
    });

    return {
      tenantId: updated.id,
      name: updated.name,
      status: updated.status,
      trialEndsAt,
      daysRemaining: 14,
    };
  }

  private static async appendPlatformInvoiceLog(entry: {
    invoiceNumber: string;
    tenantId: string;
    tenantName: string;
    billingCycle: string;
    subtotalLkr: number;
    taxRate: number;
    taxAmountLkr: number;
    amountLkr: number;
    status: string;
    gatewayProvider?: string;
    issuedAt: string;
  }) {
    if (typeof (prisma as any).setting?.findUnique !== 'function' || typeof (prisma as any).setting?.upsert !== 'function') {
      return;
    }
    try {
      const existing = await (prisma as any).setting.findUnique({ where: { key: 'PLATFORM_INVOICE_LOGS' } });
      const logs: any[] = existing?.value ? JSON.parse(existing.value) : [];
      const filtered = logs.filter((l) => l.invoiceNumber !== entry.invoiceNumber);
      const next = [
        {
          id: entry.invoiceNumber,
          ...entry,
        },
        ...filtered,
      ].slice(0, 100);

      await (prisma as any).setting.upsert({
        where: { key: 'PLATFORM_INVOICE_LOGS' },
        update: { value: JSON.stringify(next), type: 'json', group: 'platform_billing' },
        create: {
          key: 'PLATFORM_INVOICE_LOGS',
          value: JSON.stringify(next),
          type: 'json',
          group: 'platform_billing',
          description: 'Ledger of SaaS subscription invoices',
        },
      });
    } catch {
      // Optional log index failure should never block subscription update
    }
  }

  /**
   * Initiates a tenant-scoped paid checkout session with explicit VAT breakdown.
   * Marks the invoice PENDING_PAYMENT until verified via gateway webhook.
   */
  static async initiateCheckout(
    tenantId: string,
    params: {
      planKey: 'POS_ESSENTIAL' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';
      billingCycle: BillingCycle;
      provider: BillingProvider;
      taxRate?: number;
      returnUrl?: string;
      cancelUrl?: string;
    }
  ) {
    const tenant = await (prisma as any).tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new Error(`Tenant with ID ${tenantId} not found.`);

    const plans = await this.getPlans();
    const plan = plans.find((p) => p.key === String(params.planKey).toUpperCase()) || DEFAULT_PLANS['GROWTH']!;
    const cycle: BillingCycle = params.billingCycle || 'MONTHLY';
    const provider: BillingProvider = (params.provider || 'PAYHERE').toUpperCase() as BillingProvider;

    const { durationDays, subtotalLkr } = calculateCyclePricing(plan, cycle);
    const taxBreakdown = calculateSaasInvoiceTotals(subtotalLkr, params.taxRate);

    const startDate = new Date();
    const endDate = new Date(startDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    const isProd = process.env.NODE_ENV === 'production';

    let checkoutSession: Record<string, any>;

    if (provider === 'PAYHERE') {
      const merchantId = process.env.PAYHERE_MERCHANT_ID?.trim() || '';
      const merchantSecret = process.env.PAYHERE_MERCHANT_SECRET?.trim() || '';
      if (isProd && (!merchantId || !merchantSecret)) {
        const err: any = new Error('PayHere platform billing credentials are not configured in production.');
        err.statusCode = 503;
        throw err;
      }

      const effectiveMerchantId = merchantId || '1211149-DEV';
      const effectiveSecret = merchantSecret || 'dev-payhere-secret';
      const amountFormatted = taxBreakdown.amountLkr.toFixed(2);
      const secretMd5 = crypto.createHash('md5').update(effectiveSecret).digest('hex').toUpperCase();
      const hash = crypto
        .createHash('md5')
        .update(`${effectiveMerchantId}${invoiceNumber}${amountFormatted}LKR${secretMd5}`)
        .digest('hex')
        .toUpperCase();

      const apiBase = process.env.API_BASE_URL || 'http://127.0.0.1:5000';
      const appBase = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'http://127.0.0.1:3000';
      const isSandbox = process.env.PAYHERE_SANDBOX !== 'false';

      checkoutSession = {
        provider: 'PAYHERE',
        mode: merchantId && merchantSecret ? (isSandbox ? 'SANDBOX' : 'LIVE') : 'SANDBOX_PREVIEW',
        actionUrl: isSandbox
          ? 'https://sandbox.payhere.lk/pay/checkout'
          : 'https://www.payhere.lk/pay/checkout',
        fields: {
          merchant_id: effectiveMerchantId,
          return_url: params.returnUrl || `${appBase}/admin/settings?billing=success&invoice=${invoiceNumber}`,
          cancel_url: params.cancelUrl || `${appBase}/admin/settings?billing=cancelled&invoice=${invoiceNumber}`,
          notify_url: `${apiBase}/api/v1/subscriptions/webhook/payhere`,
          order_id: invoiceNumber,
          items: `XONIT ${plan.name} (${cycle})`,
          currency: 'LKR',
          amount: amountFormatted,
          hash,
          custom_1: tenantId,
          custom_2: JSON.stringify({ planKey: plan.key, billingCycle: cycle, taxRate: taxBreakdown.taxRate }),
        },
      };
    } else if (provider === 'STRIPE') {
      const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
      if (!stripeKey && isProd) {
        const err: any = new Error('Stripe platform billing key is not configured in production.');
        err.statusCode = 503;
        throw err;
      }

      if (stripeKey) {
        const appBase = process.env.ADMIN_URL || process.env.FRONTEND_URL || 'http://127.0.0.1:3000';
        const form = new URLSearchParams({
          mode: 'payment',
          'line_items[0][price_data][currency]': 'lkr',
          'line_items[0][price_data][product_data][name]': `XONIT ${plan.name} (${cycle})`,
          'line_items[0][price_data][unit_amount]': String(Math.round(taxBreakdown.amountLkr * 100)),
          'line_items[0][quantity]': '1',
          success_url: params.returnUrl || `${appBase}/admin/settings?billing=success&invoice=${invoiceNumber}`,
          cancel_url: params.cancelUrl || `${appBase}/admin/settings?billing=cancelled&invoice=${invoiceNumber}`,
          'metadata[tenantId]': tenantId,
          'metadata[invoiceNumber]': invoiceNumber,
          'metadata[planKey]': plan.key,
          'metadata[billingCycle]': cycle,
        });

        const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        });
        const stripeJson: any = await stripeRes.json();
        if (!stripeRes.ok) {
          throw new Error(stripeJson?.error?.message || 'Failed to create Stripe checkout session.');
        }

        checkoutSession = {
          provider: 'STRIPE',
          mode: stripeKey.startsWith('sk_live_') ? 'LIVE' : 'TEST',
          sessionId: stripeJson.id,
          checkoutUrl: stripeJson.url,
        };
      } else {
        checkoutSession = {
          provider: 'STRIPE',
          mode: 'TEST_PREVIEW',
          sessionId: `cs_test_${invoiceNumber}`,
          checkoutUrl: null,
        };
      }
    } else {
      throw new Error(`Unsupported billing provider: ${provider}`);
    }

    const pendingInvoice: SaasInvoiceRecord = {
      id: invoiceNumber,
      invoiceNumber,
      planKey: plan.key,
      planName: plan.name,
      billingCycle: cycle,
      ...taxBreakdown,
      currency: 'LKR',
      paymentReference: checkoutSession.sessionId || invoiceNumber,
      gatewayProvider: provider,
      status: 'PENDING_PAYMENT',
      issuedAt: startDate.toISOString(),
      periodStart: startDate.toISOString(),
      periodEnd: endDate.toISOString(),
    };

    const existingSettings = (tenant.settings as Record<string, any>) || {};
    const existingInvoices: SaasInvoiceRecord[] = Array.isArray(existingSettings.invoices)
      ? existingSettings.invoices
      : [];

    await (prisma as any).tenant.update({
      where: { id: tenantId },
      data: {
        settings: {
          ...existingSettings,
          invoices: [pendingInvoice, ...existingInvoices].slice(0, 100),
        },
      },
    });

    await this.appendPlatformInvoiceLog({
      invoiceNumber,
      tenantId,
      tenantName: tenant.name,
      billingCycle: cycle,
      subtotalLkr: taxBreakdown.subtotalLkr,
      taxRate: taxBreakdown.taxRate,
      taxAmountLkr: taxBreakdown.taxAmountLkr,
      amountLkr: taxBreakdown.amountLkr,
      status: 'PENDING_PAYMENT',
      gatewayProvider: provider,
      issuedAt: pendingInvoice.issuedAt,
    });

    return {
      invoice: pendingInvoice,
      checkout: checkoutSession,
    };
  }

  /**
   * Verifies gateway webhook signatures (PayHere MD5 or Stripe HMAC) and idempotently
   * activates tenant subscriptions on verified payment or schedules retries on failure.
   */
  static async handleBillingWebhook(
    providerRaw: string,
    payload: Record<string, any>,
    rawBody?: string,
    signatureHeader?: string
  ) {
    const provider = String(providerRaw || '').toUpperCase() as BillingProvider;
    const isProd = process.env.NODE_ENV === 'production';

    let tenantId = '';
    let invoiceNumber = '';
    let paymentReference = '';
    let planKey: any = 'GROWTH';
    let billingCycle: BillingCycle = 'MONTHLY';
    let paymentOutcome: 'PAID' | 'FAILED' = 'FAILED';
    let failureReason = '';

    if (provider === 'PAYHERE') {
      const secret = process.env.PAYHERE_MERCHANT_SECRET?.trim() || (!isProd ? 'dev-payhere-secret' : '');
      if (!secret || !verifyPayHereSubscriptionSignature(payload, secret)) {
        const err: any = new Error('Invalid PayHere webhook signature.');
        err.statusCode = 401;
        throw err;
      }

      invoiceNumber = String(payload.order_id || '');
      paymentReference = String(payload.payment_id || payload.order_id || '');
      tenantId = String(payload.custom_1 || '');
      try {
        const meta = payload.custom_2 ? JSON.parse(String(payload.custom_2)) : {};
        if (meta.planKey) planKey = String(meta.planKey).toUpperCase();
        if (meta.billingCycle) billingCycle = meta.billingCycle as BillingCycle;
      } catch {}

      const statusCode = String(payload.status_code || '');
      if (statusCode === '2') {
        paymentOutcome = 'PAID';
      } else {
        paymentOutcome = 'FAILED';
        failureReason = String(payload.status_message || `PayHere status_code=${statusCode}`);
      }
    } else if (provider === 'STRIPE') {
      const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || (!isProd ? 'whsec_test_secret' : '');
      const bodyToVerify = rawBody || JSON.stringify(payload);
      if (!secret || !verifyStripeWebhookSignature(bodyToVerify, signatureHeader, secret)) {
        const err: any = new Error('Invalid Stripe webhook signature.');
        err.statusCode = 401;
        throw err;
      }

      const eventType = String(payload.type || '');
      const obj = payload.data?.object || {};
      const meta = obj.metadata || {};
      tenantId = String(meta.tenantId || '');
      invoiceNumber = String(meta.invoiceNumber || '');
      if (meta.planKey) planKey = String(meta.planKey).toUpperCase();
      if (meta.billingCycle) billingCycle = meta.billingCycle as BillingCycle;
      paymentReference = String(obj.payment_intent || obj.id || invoiceNumber);

      if (eventType === 'checkout.session.completed' || eventType === 'invoice.paid') {
        paymentOutcome = 'PAID';
      } else if (eventType === 'invoice.payment_failed' || eventType === 'checkout.session.expired') {
        paymentOutcome = 'FAILED';
        failureReason = String(obj.last_payment_error?.message || eventType);
      } else {
        return { ignored: true, eventType };
      }
    } else {
      const err: any = new Error(`Unsupported webhook provider: ${providerRaw}`);
      err.statusCode = 400;
      throw err;
    }

    if (!tenantId) {
      const err: any = new Error('Missing tenant metadata in billing webhook.');
      err.statusCode = 400;
      throw err;
    }

    const tenant = await (prisma as any).tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      const err: any = new Error(`Tenant with ID ${tenantId} not found.`);
      err.statusCode = 404;
      throw err;
    }

    const existingSettings = (tenant.settings as Record<string, any>) || {};
    const existingInvoices: SaasInvoiceRecord[] = Array.isArray(existingSettings.invoices)
      ? existingSettings.invoices
      : [];
    const processedIds: string[] = Array.isArray(existingSettings.processedPaymentIds)
      ? existingSettings.processedPaymentIds
      : [];

    const existingInv = existingInvoices.find((i) => i.invoiceNumber === invoiceNumber);
    if (
      (paymentReference && processedIds.includes(`${provider}:${paymentReference}`) && existingInv?.status === 'PAID') ||
      existingInv?.status === 'PAID'
    ) {
      return {
        processed: false,
        alreadyProcessed: true,
        invoiceNumber,
        tenantId,
      };
    }

    if (paymentOutcome === 'FAILED') {
      const currentRetry = existingSettings.billingRetry || { retryCount: 0, maxRetries: 3 };
      const nextRetryCount = (Number(currentRetry.retryCount) || 0) + 1;
      const nextRetryAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const updatedInvoices = existingInvoices.map((inv) =>
        inv.invoiceNumber === invoiceNumber
          ? { ...inv, status: 'FAILED' as const, failureReason, paymentReference }
          : inv
      );

      await (prisma as any).tenant.update({
        where: { id: tenantId },
        data: {
          settings: {
            ...existingSettings,
            invoices: updatedInvoices,
            billingRetry: {
              retryCount: nextRetryCount,
              maxRetries: 3,
              nextRetryAt,
              lastAttemptAt: new Date().toISOString(),
              lastFailureReason: failureReason,
              lastInvoiceNumber: invoiceNumber,
            },
          },
        },
      });

      if (existingInv) {
        await this.appendPlatformInvoiceLog({
          invoiceNumber: existingInv.invoiceNumber,
          tenantId,
          tenantName: tenant.name,
          billingCycle: existingInv.billingCycle,
          subtotalLkr: existingInv.subtotalLkr,
          taxRate: existingInv.taxRate,
          taxAmountLkr: existingInv.taxAmountLkr,
          amountLkr: existingInv.amountLkr,
          status: 'FAILED',
          gatewayProvider: provider,
          issuedAt: existingInv.issuedAt,
        });
      }

      logger.warn(`[BillingWebhook] Payment failed for tenant [${tenant.name}] invoice [${invoiceNumber}] (retry ${nextRetryCount}/3): ${failureReason}`);
      return {
        processed: true,
        status: 'FAILED',
        invoiceNumber,
        retryCount: nextRetryCount,
        nextRetryAt,
      };
    }

    // Verified PAID outcome: activate tenant subscription cleanly
    const activationResult = await this.activateSubscription(tenantId, {
      planKey,
      billingCycle,
      paymentReference,
      gatewayProvider: provider,
      existingInvoiceNumber: invoiceNumber,
      taxRate: existingInv?.taxRate,
    });

    // Store idempotency marker
    const nextSettings = (activationResult.tenant.settings as Record<string, any>) || {};
    await (prisma as any).tenant.update({
      where: { id: tenantId },
      data: {
        settings: {
          ...nextSettings,
          processedPaymentIds: Array.from(new Set([...processedIds, `${provider}:${paymentReference}`])).slice(-50),
        },
      },
    });

    return {
      processed: true,
      status: 'PAID',
      ...activationResult,
    };
  }

  static async getTenantInvoices(tenantId: string) {
    const tenant = await (prisma as any).tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, name: true, status: true, subscriptionTier: true, settings: true },
    });
    if (!tenant) throw new Error(`Tenant with ID ${tenantId} not found.`);
    const settings = (tenant.settings as Record<string, any>) || {};
    return {
      tenantId: tenant.id,
      tenantName: tenant.name,
      subscriptionTier: tenant.subscriptionTier,
      invoices: Array.isArray(settings.invoices) ? settings.invoices : [],
      billingRetry: settings.billingRetry || null,
    };
  }

  /**
   * Activates a paid subscription for a tenant with custom billing cycle, VAT breakdown, and LKR invoicing.
   */
  static async activateSubscription(
    tenantId: string,
    params: {
      planKey: 'POS_ESSENTIAL' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';
      billingCycle: BillingCycle;
      customMonthlyPriceLkr?: number;
      paymentReference?: string;
      gatewayProvider?: string;
      existingInvoiceNumber?: string;
      taxRate?: number;
    }
  ) {
    const tenant = await (prisma as any).tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new Error(`Tenant with ID ${tenantId} not found.`);

    const plans = await this.getPlans();
    const plan = plans.find((p) => p.key === params.planKey.toUpperCase()) || DEFAULT_PLANS['GROWTH']!;

    const cycle = params.billingCycle || 'MONTHLY';
    const { durationDays, subtotalLkr } = calculateCyclePricing(plan, cycle, params.customMonthlyPriceLkr);
    const taxBreakdown = calculateSaasInvoiceTotals(subtotalLkr, params.taxRate);

    const startDate = new Date();
    const endDate = new Date(startDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

    const invoiceNumber =
      params.existingInvoiceNumber ||
      `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    const existingSettings = (tenant.settings as Record<string, any>) || {};
    const invoices: SaasInvoiceRecord[] = Array.isArray(existingSettings.invoices)
      ? existingSettings.invoices
      : [];

    const newInvoice: SaasInvoiceRecord = {
      id: invoiceNumber,
      invoiceNumber,
      planKey: plan.key,
      planName: plan.name,
      billingCycle: cycle,
      ...taxBreakdown,
      currency: 'LKR',
      paymentReference: params.paymentReference || 'DIRECT_PAYMENT',
      gatewayProvider: params.gatewayProvider || 'PLATFORM_ADMIN',
      status: 'PAID',
      issuedAt: startDate.toISOString(),
      paidAt: startDate.toISOString(),
      periodStart: startDate.toISOString(),
      periodEnd: endDate.toISOString(),
    };

    const dedupedInvoices = invoices.filter((inv) => inv.invoiceNumber !== invoiceNumber);

    const updatedSettings = {
      ...existingSettings,
      subscription: {
        planKey: plan.key,
        billingCycle: cycle,
        currentPeriodStart: startDate.toISOString(),
        currentPeriodEnd: endDate.toISOString(),
        subtotalLkr: taxBreakdown.subtotalLkr,
        taxRate: taxBreakdown.taxRate,
        taxAmountLkr: taxBreakdown.taxAmountLkr,
        amountLkr: taxBreakdown.amountLkr,
      },
      billingRetry: {
        retryCount: 0,
        maxRetries: 3,
        nextRetryAt: null,
        lastFailureReason: null,
      },
      invoices: [newInvoice, ...dedupedInvoices].slice(0, 100),
    };

    const updatedTenant = await (prisma as any).tenant.update({
      where: { id: tenantId },
      data: {
        status: 'ACTIVE',
        subscriptionTier: plan.key,
        maxBranches: plan.maxBranches,
        maxUsers: plan.maxUsers,
        settings: updatedSettings,
      },
    });

    await this.appendPlatformInvoiceLog({
      invoiceNumber,
      tenantId,
      tenantName: tenant.name,
      billingCycle: cycle,
      subtotalLkr: taxBreakdown.subtotalLkr,
      taxRate: taxBreakdown.taxRate,
      taxAmountLkr: taxBreakdown.taxAmountLkr,
      amountLkr: taxBreakdown.amountLkr,
      status: 'PAID',
      gatewayProvider: newInvoice.gatewayProvider,
      issuedAt: newInvoice.issuedAt,
    });

    logger.info(
      `Activated [${cycle}] subscription for tenant [${tenant.name}] - Subtotal LKR ${taxBreakdown.subtotalLkr}, Tax ${taxBreakdown.taxRate}% (${taxBreakdown.taxAmountLkr}), Total LKR ${taxBreakdown.amountLkr} (Invoice: ${invoiceNumber})`
    );

    return {
      tenant: updatedTenant,
      invoice: newInvoice,
    };
  }

  /**
   * Retrieves real-time subscription, trial status, and days remaining.
   */
  static async getTenantSubscriptionStatus(tenantId: string) {
    const tenant = await (prisma as any).tenant.findUnique({
      where: { id: tenantId },
      include: {
        _count: {
          select: { branches: true, users: true },
        },
      },
    });

    if (!tenant) throw new Error(`Tenant with ID ${tenantId} not found.`);

    const settings = (tenant.settings as Record<string, any>) || {};
    const now = new Date();

    let isTrial = tenant.status === 'TRIAL';
    let daysRemaining = 0;
    let periodEnd: string | null = null;

    if (isTrial && settings.trialEndsAt) {
      const trialEnd = new Date(settings.trialEndsAt);
      const diffMs = trialEnd.getTime() - now.getTime();
      daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    } else if (settings.subscription?.currentPeriodEnd) {
      const subEnd = new Date(settings.subscription.currentPeriodEnd);
      const diffMs = subEnd.getTime() - now.getTime();
      daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
      periodEnd = settings.subscription.currentPeriodEnd;
    }

    return {
      tenantId: tenant.id,
      name: tenant.name,
      status: tenant.status,
      subscriptionTier: tenant.subscriptionTier,
      isTrial,
      daysRemaining,
      currentPeriodEnd: periodEnd,
      currency: tenant.currency || 'LKR',
      quotas: {
        branches: { current: tenant._count.branches, max: tenant.maxBranches },
        users: { current: tenant._count.users, max: tenant.maxUsers },
      },
      latestInvoice: settings.invoices?.[0] || null,
    };
  }

  /**
   * Automated Dunning Engine:
   * Checks for overdue subscriptions and handles grace periods and auto-suspensions.
   */
  static async runDunningCheck() {
    const tenants = await (prisma as any).tenant.findMany({
      where: {
        status: { in: ['ACTIVE', 'TRIAL'] }
      }
    });

    const now = new Date().getTime();
    const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000; // 3-day grace period

    const suspended: string[] = [];
    const inGracePeriod: string[] = [];

    for (const tenant of tenants) {
      const settings = (tenant.settings as Record<string, any>) || {};
      let expirationTime: number | null = null;

      if (tenant.status === 'TRIAL' && settings.trialEndsAt) {
        expirationTime = new Date(settings.trialEndsAt).getTime();
      } else if (settings.subscription?.currentPeriodEnd) {
        expirationTime = new Date(settings.subscription.currentPeriodEnd).getTime();
      }

      if (expirationTime && expirationTime < now) {
        const overdueMs = now - expirationTime;
        if (overdueMs > GRACE_PERIOD_MS) {
          // Suspend tenant
          await (prisma as any).tenant.update({
            where: { id: tenant.id },
            data: { status: 'SUSPENDED' }
          });
          logger.warn(`Tenant [${tenant.name}] suspended due to overdue subscription payment (${Math.round(overdueMs / 86400000)} days overdue).`);
          suspended.push(tenant.id);
        } else {
          inGracePeriod.push(tenant.id);
        }
      }
    }

    return {
      processedCount: tenants.length,
      suspended,
      inGracePeriod
    };
  }

  /**
   * Create a plan or live-demo request from either the public landing page or an existing tenant.
   */
  static async createPlanRequest(input: {
    source?: 'LANDING_PAGE' | 'TENANT_UPGRADE';
    requestedPlanKey: string;
    billingCycle?: BillingCycle;
    name: string;
    businessName?: string;
    phone: string;
    email?: string;
    businessType?: string;
    location?: string;
    notes?: string;
    tenantId?: string;
  }) {
    const cleanName = String(input.name || '').trim();
    const cleanPhone = String(input.phone || '').trim();
    const cleanPlan = String(input.requestedPlanKey || 'GROWTH').trim().toUpperCase();

    if (!cleanName || !cleanPhone) {
      throw new Error('Contact name and phone/WhatsApp number are required.');
    }

    let tenantName: string | undefined;
    let currentTier: string | undefined;
    if (input.tenantId) {
      const tenant = await (prisma as any).tenant.findUnique({
        where: { id: input.tenantId },
        select: { id: true, name: true, subscriptionTier: true },
      });
      if (!tenant) throw new Error('Tenant not found.');
      tenantName = tenant.name;
      currentTier = tenant.subscriptionTier;
    }

    const setting = await (prisma as any).setting.findUnique({
      where: { key: 'PLATFORM_PLAN_REQUESTS' },
    });
    const list: any[] = setting?.value ? JSON.parse(setting.value) : [];

    const now = new Date().toISOString();
    const entry = {
      id: `req-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
      source: input.source || (input.tenantId ? 'TENANT_UPGRADE' : 'LANDING_PAGE'),
      status: 'PENDING',
      requestedPlanKey: cleanPlan,
      billingCycle: input.billingCycle || 'MONTHLY',
      name: cleanName,
      businessName: String(input.businessName || tenantName || '').trim() || null,
      phone: cleanPhone,
      email: input.email ? String(input.email).trim() : null,
      businessType: input.businessType ? String(input.businessType).trim() : null,
      location: input.location ? String(input.location).trim() : null,
      notes: input.notes ? String(input.notes).trim() : null,
      tenantId: input.tenantId || null,
      tenantName: tenantName || null,
      currentTier: currentTier || null,
      createdAt: now,
      updatedAt: now,
    };

    const nextList = [entry, ...list].slice(0, 500);
    await (prisma as any).setting.upsert({
      where: { key: 'PLATFORM_PLAN_REQUESTS' },
      update: { value: JSON.stringify(nextList), group: 'platform_plan_requests' },
      create: {
        key: 'PLATFORM_PLAN_REQUESTS',
        value: JSON.stringify(nextList),
        type: 'json',
        group: 'platform_plan_requests',
        description: 'Incoming SaaS plan & demo requests for SuperAdmin triage',
      },
    });

    logger.info(`Plan request submitted [${entry.id}] (${entry.requestedPlanKey}) from ${entry.name} (${entry.phone})`);

    // Fire-and-forget mobile push / Telegram / SMS / Webhook notification
    PlatformAlertService.dispatchAlert('PLAN_REQUEST', {
      title: `New Plan Request: ${entry.requestedPlanKey} (${entry.billingCycle})`,
      body: `${entry.name}${entry.businessName ? ` · ${entry.businessName}` : ''} | ${entry.phone}${entry.location ? ` | ${entry.location}` : ''}`,
      url: '/superadmin?tab=plan-requests',
      metadata: {
        requestId: entry.id,
        source: entry.source,
        requestedPlanKey: entry.requestedPlanKey,
        phone: entry.phone,
      },
    }).catch((err) => logger.warn(`[PlatformAlert] PLAN_REQUEST dispatch warning: ${err?.message}`));

    return entry;
  }

  /**
   * Super Admin: List all incoming plan & demo requests newest first.
   */
  static async getPlanRequests() {
    const setting = await (prisma as any).setting.findUnique({
      where: { key: 'PLATFORM_PLAN_REQUESTS' },
    });
    const list: any[] = setting?.value ? JSON.parse(setting.value) : [];
    return list;
  }

  /**
   * Super Admin: Update a plan request's workflow status.
   */
  static async updatePlanRequestStatus(
    requestId: string,
    status: 'PENDING' | 'CONTACTED' | 'APPROVED' | 'DISMISSED',
    adminNote?: string
  ) {
    const setting = await (prisma as any).setting.findUnique({
      where: { key: 'PLATFORM_PLAN_REQUESTS' },
    });
    const list: any[] = setting?.value ? JSON.parse(setting.value) : [];
    const idx = list.findIndex((r) => r.id === requestId);
    if (idx === -1) {
      throw new Error(`Plan request ${requestId} not found.`);
    }

    list[idx] = {
      ...list[idx],
      status,
      ...(adminNote !== undefined ? { adminNote } : {}),
      updatedAt: new Date().toISOString(),
    };

    await (prisma as any).setting.upsert({
      where: { key: 'PLATFORM_PLAN_REQUESTS' },
      update: { value: JSON.stringify(list), group: 'platform_plan_requests' },
      create: {
        key: 'PLATFORM_PLAN_REQUESTS',
        value: JSON.stringify(list),
        type: 'json',
        group: 'platform_plan_requests',
      },
    });

    return list[idx];
  }
}
