import crypto from 'crypto';
import prisma from '../config/prisma';
import { redisClient } from '../config/redis';
import { paymentService } from '../services/payment.service';
import { otpService } from '../services/otp.service';
import { onepayService } from '../services/gateways/onepay.service';
import { FardarService } from '../services/fardar.service';
import { WhatsAppService } from '../services/whatsapp.service';
import { TenantIntegrationService } from '../services/tenant-integration.service';

jest.mock('../config/prisma', () => ({
  __esModule: true,
  default: {
    order: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    setting: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock('../config/redis', () => ({
  redisClient: {
    set: jest.fn().mockResolvedValue('OK'),
    get: jest.fn().mockResolvedValue(null),
    del: jest.fn().mockResolvedValue(1),
  },
}));

jest.mock('../services/tenant-integration.service', () => ({
  TenantIntegrationService: {
    getTenantIntegrations: jest.fn(),
  },
}));

describe('P3.2 Strict Production Integration Guards (No Silent Mock/Sandbox Fallbacks)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    (redisClient.set as jest.Mock).mockResolvedValue('OK');
    (redisClient.get as jest.Mock).mockResolvedValue(null);
    (redisClient.del as jest.Mock).mockResolvedValue(1);
    process.env = { ...originalEnv, NODE_ENV: 'production' };
    delete process.env.ALLOW_MOCK_INTEGRATIONS;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.SEND_LK_API_KEY;
    delete process.env.ONEPAY_APP_ID;
    delete process.env.ONEPAY_APP_TOKEN;
    delete process.env.ONEPAY_HASH_SALT;
    delete process.env.FARDAR_API_URL;
    delete process.env.FARDAR_API_KEY;
    delete process.env.FARDAR_CLIENT_ID;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('blocks internal /mock-gateway redirect and hardcoded webhook secret fallback in production', async () => {
    (prisma.order.findUnique as jest.Mock).mockResolvedValue({
      id: 'ord-1',
      orderNumber: 'ORD-100',
      total: 5000,
      customer: null,
      shippingAddress: {},
    });
    (prisma.setting.findUnique as jest.Mock).mockResolvedValue(null);

    await expect(paymentService.initiatePayment('ord-1', 'mintpay')).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });

    const payload = { eventId: 'evt-1', orderNumber: 'ORD-100', status: 'PAID' };
    const hardcodedSig = crypto
      .createHmac('sha256', 'laural-clothing-mock-secret')
      .update(JSON.stringify(payload))
      .digest('hex');

    await expect(paymentService.handleWebhook('mintpay', payload, hardcodedSig)).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });
  });

  it('rejects OTP SMS send and cleans Redis key in production when SEND_LK_API_KEY is missing', async () => {
    await expect(otpService.sendOtp('+94771234567')).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });
    expect(redisClient.del).toHaveBeenCalledWith('otp:+94771234567');
  });

  it('blocks OnePay sandbox checkout simulation and rejects invalid webhook hashes in production', async () => {
    await expect(
      onepayService.createPaymentSession({ id: 'o1', orderNumber: 'ORD-1', total: 2500 })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });

    process.env.ONEPAY_APP_ID = 'app-1';
    process.env.ONEPAY_HASH_SALT = 'real-salt';
    (prisma.order.findFirst as jest.Mock).mockResolvedValue({ id: 'o1', orderNumber: 'ORD-1' });

    await expect(
      onepayService.processWebhook({
        orderNumber: 'ORD-1',
        amount: '2500.00',
        status: 'SUCCESS',
        hash: 'forged-hash',
      })
    ).rejects.toThrow('Invalid OnePay webhook signature');
  });

  it('blocks Fardar mockCreateShipment and mockTrackShipment fallbacks in production', async () => {
    await expect(
      FardarService.createShipment({
        orderId: 'o1',
        customerName: 'A',
        customerPhone: '077',
        customerAddress1: '123',
        customerAddress2: '',
        customerAddress3: '',
        city: 'Colombo',
        district: 'Colombo',
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });

    await expect(FardarService.trackShipment('FDR-123')).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });
  });

  it('blocks WhatsApp wamid.sandbox_ simulation in production when Meta credentials are not live', async () => {
    (TenantIntegrationService.getTenantIntegrations as jest.Mock).mockResolvedValue({
      messaging: {
        whatsapp: {
          enabled: true,
          isSandbox: true,
          phoneNumberId: '',
          accessToken: '',
        },
      },
    });

    await expect(WhatsAppService.sendTextMessage('t-1', '0771234567', 'Hello')).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTEGRATION_UNCONFIGURED',
    });
  });

  it('still permits local dev/test sandbox simulation when NODE_ENV !== production', async () => {
    process.env.NODE_ENV = 'test';

    const onepayDev = await onepayService.createPaymentSession({ id: 'o2', orderNumber: 'ORD-2', total: 1000 });
    expect(onepayDev.redirectUrl).toContain('simulated=true');

    (TenantIntegrationService.getTenantIntegrations as jest.Mock).mockResolvedValue({
      messaging: {
        whatsapp: {
          enabled: true,
          isSandbox: true,
          phoneNumberId: '',
          accessToken: '',
        },
      },
    });
    const waDev = await WhatsAppService.sendTextMessage('t-1', '0771234567', 'Dev test');
    expect(waDev.mode).toBe('SANDBOX');
    expect(waDev.status).toBe('SIMULATED');
  });
});
