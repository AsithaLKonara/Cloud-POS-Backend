import crypto from 'crypto';
import prisma from '../config/prisma';
import {
  SubscriptionService,
  calculateSaasInvoiceTotals,
  verifyPayHereSubscriptionSignature,
  verifyStripeWebhookSignature,
} from '../services/subscription.service';

jest.mock('../config/prisma', () => ({
  __esModule: true,
  default: {
    setting: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    tenant: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  },
}));

describe('P3.1 Real SaaS Billing Gateway, Webhooks, VAT Tax & Failed Payment Retries', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.setting.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.setting.upsert as jest.Mock).mockResolvedValue({ key: 'PLATFORM_INVOICE_LOGS' });
  });

  it('computes deterministic VAT/SSCL breakdown on SaaS invoices', () => {
    const withVat = calculateSaasInvoiceTotals(10000, 18);
    expect(withVat).toEqual({
      subtotalLkr: 10000,
      taxRate: 18,
      taxAmountLkr: 1800,
      amountLkr: 11800,
      taxLabel: 'VAT/SSCL',
    });

    const zeroVat = calculateSaasInvoiceTotals(9500, 0);
    expect(zeroVat.amountLkr).toBe(9500);
    expect(zeroVat.taxAmountLkr).toBe(0);
  });

  it('creates PENDING_PAYMENT invoice with signed PayHere checkout session before activation', async () => {
    process.env.PAYHERE_MERCHANT_ID = '1220001';
    process.env.PAYHERE_MERCHANT_SECRET = 'secret-test-key';

    const tenantRecord = {
      id: 'tenant-1',
      name: 'Ceylon Brew Cafe',
      status: 'TRIAL',
      subscriptionTier: 'STARTER',
      settings: {},
    };
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenantRecord);
    (prisma.tenant.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
      ...tenantRecord,
      ...data,
    }));

    const result = await SubscriptionService.initiateCheckout('tenant-1', {
      planKey: 'GROWTH',
      billingCycle: 'MONTHLY',
      provider: 'PAYHERE',
      taxRate: 18,
    });

    expect(result.invoice.status).toBe('PENDING_PAYMENT');
    expect(result.invoice.subtotalLkr).toBe(9500);
    expect(result.invoice.taxAmountLkr).toBe(1710);
    expect(result.invoice.amountLkr).toBe(11210);
    expect(result.checkout.provider).toBe('PAYHERE');
    expect(result.checkout.fields.amount).toBe('11210.00');
    expect(result.checkout.fields.hash).toMatch(/^[A-F0-9]{32}$/);
    // Must not promote tenant to ACTIVE until webhook succeeds
    expect((prisma.tenant.update as jest.Mock).mock.calls[0][0].data.status).toBeUndefined();
  });

  it('verifies PayHere MD5 webhooks, activates PAID invoices idempotently, and rejects tampered signatures', async () => {
    const secret = 'secret-test-key';
    process.env.PAYHERE_MERCHANT_SECRET = secret;

    const pendingInvoice = {
      id: 'INV-TEST-01',
      invoiceNumber: 'INV-TEST-01',
      planKey: 'GROWTH',
      planName: 'Growth Business',
      billingCycle: 'MONTHLY',
      subtotalLkr: 9500,
      taxRate: 18,
      taxAmountLkr: 1710,
      taxLabel: 'VAT/SSCL',
      amountLkr: 11210,
      currency: 'LKR',
      status: 'PENDING_PAYMENT',
      issuedAt: new Date().toISOString(),
      periodStart: new Date().toISOString(),
      periodEnd: new Date().toISOString(),
    };

    const tenantState: any = {
      id: 'tenant-1',
      name: 'Ceylon Brew Cafe',
      status: 'TRIAL',
      subscriptionTier: 'STARTER',
      settings: { invoices: [pendingInvoice] },
    };

    (prisma.tenant.findUnique as jest.Mock).mockImplementation(async () => tenantState);
    (prisma.tenant.update as jest.Mock).mockImplementation(async ({ data }: any) => {
      Object.assign(tenantState, data);
      return tenantState;
    });

    const secretMd5 = crypto.createHash('md5').update(secret).digest('hex').toUpperCase();
    const md5sig = crypto
      .createHash('md5')
      .update(`1220001INV-TEST-0111210.00LKR2${secretMd5}`)
      .digest('hex')
      .toUpperCase();

    const validPayload = {
      merchant_id: '1220001',
      order_id: 'INV-TEST-01',
      payment_id: 'PH-PAY-991',
      payhere_amount: '11210.00',
      payhere_currency: 'LKR',
      status_code: '2',
      md5sig,
      custom_1: 'tenant-1',
      custom_2: JSON.stringify({ planKey: 'GROWTH', billingCycle: 'MONTHLY' }),
    };

    expect(verifyPayHereSubscriptionSignature(validPayload, secret)).toBe(true);
    expect(verifyPayHereSubscriptionSignature({ ...validPayload, md5sig: 'BAD0000' }, secret)).toBe(false);

    // Tampered webhook must throw 401
    await expect(
      SubscriptionService.handleBillingWebhook('PAYHERE', { ...validPayload, md5sig: 'TAMPERED' })
    ).rejects.toMatchObject({ statusCode: 401 });

    // Valid webhook activates tenant & marks invoice PAID
    const okRes: any = await SubscriptionService.handleBillingWebhook('PAYHERE', validPayload);
    expect(okRes.processed).toBe(true);
    expect(okRes.status).toBe('PAID');
    expect(tenantState.status).toBe('ACTIVE');
    expect(tenantState.subscriptionTier).toBe('GROWTH');
    expect(tenantState.settings.invoices[0].status).toBe('PAID');

    // Duplicate replay must be idempotent
    const replayRes: any = await SubscriptionService.handleBillingWebhook('PAYHERE', validPayload);
    expect(replayRes.alreadyProcessed).toBe(true);
  });

  it('verifies Stripe HMAC webhook signatures and schedules retry metadata on failed payment events', async () => {
    const stripeSecret = 'whsec_test_p31_secret';
    process.env.STRIPE_WEBHOOK_SECRET = stripeSecret;

    const failedInvoice = {
      id: 'INV-STR-02',
      invoiceNumber: 'INV-STR-02',
      planKey: 'ENTERPRISE',
      planName: 'Enterprise',
      billingCycle: 'MONTHLY',
      subtotalLkr: 18500,
      taxRate: 18,
      taxAmountLkr: 3330,
      taxLabel: 'VAT/SSCL',
      amountLkr: 21830,
      currency: 'LKR',
      status: 'PENDING_PAYMENT',
      issuedAt: new Date().toISOString(),
      periodStart: new Date().toISOString(),
      periodEnd: new Date().toISOString(),
    };

    const tenantState: any = {
      id: 'tenant-str',
      name: 'Island Logistics',
      status: 'TRIAL',
      subscriptionTier: 'STARTER',
      settings: { invoices: [failedInvoice] },
    };
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValue(tenantState);
    (prisma.tenant.update as jest.Mock).mockImplementation(async ({ data }: any) => {
      Object.assign(tenantState, data);
      return tenantState;
    });

    const eventPayload = {
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_fail_123',
          last_payment_error: { message: 'Your card was declined' },
          metadata: {
            tenantId: 'tenant-str',
            invoiceNumber: 'INV-STR-02',
            planKey: 'ENTERPRISE',
            billingCycle: 'MONTHLY',
          },
        },
      },
    };
    const rawBody = JSON.stringify(eventPayload);
    const ts = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', stripeSecret).update(`${ts}.${rawBody}`).digest('hex');
    const sigHeader = `t=${ts},v1=${v1}`;

    expect(verifyStripeWebhookSignature(rawBody, sigHeader, stripeSecret)).toBe(true);
    expect(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=invalid`, stripeSecret)).toBe(false);

    const res: any = await SubscriptionService.handleBillingWebhook('STRIPE', eventPayload, rawBody, sigHeader);
    expect(res.processed).toBe(true);
    expect(res.status).toBe('FAILED');
    expect(res.retryCount).toBe(1);
    expect(tenantState.status).toBe('TRIAL'); // Must NOT activate
    expect(tenantState.settings.billingRetry.lastFailureReason).toBe('Your card was declined');
  });
});
