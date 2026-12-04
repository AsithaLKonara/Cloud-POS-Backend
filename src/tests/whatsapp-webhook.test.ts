import { WhatsAppWebhookService } from '../services/whatsapp-webhook.service';
import prisma from '../config/prisma';
import { TenantIntegrationService } from '../services/tenant-integration.service';
import { WhatsAppAgentToolsService } from '../services/whatsapp-agent-tools.service';
import { AiRagService } from '../services/ai-rag.service';

jest.mock('../config/prisma', () => {
  const db: any = {
    tenantIntegrationCredential: { findFirst: jest.fn() },
    tenant: { findUnique: jest.fn() },
    customer: { findFirst: jest.fn(), create: jest.fn() },
    whatsAppMessage: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  };
  return { __esModule: true, default: db };
});

jest.mock('../services/tenant-integration.service', () => ({
  TenantIntegrationService: {
    getTenantIntegrations: jest.fn(),
  },
}));

jest.mock('../services/whatsapp-agent-tools.service', () => ({
  WhatsAppAgentToolsService: {
    simulateAgentConversation: jest.fn(),
  },
}));

jest.mock('../services/ai-rag.service', () => ({
  AiRagService: {
    answerQuestion: jest.fn(),
  },
}));

describe('WhatsApp Webhook & Interactive Conversational Engine', () => {
  const testTenantId = 'c9731788-2234-4734-ab77-295f6c561bef';
  const testPhoneId = '1048592019482';
  const testWabaId = '1029482019482';
  const customerPhone = '94770001122';

  const mockedPrisma = prisma as any;
  let storedCustomers: any[] = [];
  let storedMessages: any[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    storedCustomers = [];
    storedMessages = [];

    (TenantIntegrationService.getTenantIntegrations as jest.Mock).mockResolvedValue({
      messaging: {
        whatsapp: {
          enabled: true,
          environment: 'SANDBOX',
          phoneNumberId: testPhoneId,
          wabaId: testWabaId,
        },
      },
    });
    (WhatsAppAgentToolsService.simulateAgentConversation as jest.Mock).mockResolvedValue({
      answer: 'We are open Monday through Saturday from 9:00 AM to 8:00 PM.',
      toolCallsExecuted: [],
    });
    (AiRagService.answerQuestion as jest.Mock).mockResolvedValue({
      answer: 'Our retail showroom is open 9:00 AM to 8:00 PM daily.',
    });

    mockedPrisma.tenantIntegrationCredential.findFirst.mockResolvedValue({
      tenantId: testTenantId,
      category: 'MESSAGING_WHATSAPP',
      accountIdentifier: testPhoneId,
    });
    mockedPrisma.tenant.findUnique.mockResolvedValue({
      id: testTenantId,
      name: 'XONIT Flagship',
    });
    mockedPrisma.customer.findFirst.mockImplementation(async ({ where }: any) => {
      const needle = where?.phone?.contains || '';
      return storedCustomers.find((c) => c.tenantId === where?.tenantId && c.phone.includes(needle)) || null;
    });
    mockedPrisma.customer.create.mockImplementation(async ({ data }: any) => {
      const created = {
        id: `cust-${storedCustomers.length + 1}`,
        tenantId: data.tenant?.connect?.id || testTenantId,
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        customerType: data.customerType,
      };
      storedCustomers.push(created);
      return created;
    });
    mockedPrisma.whatsAppMessage.create.mockImplementation(async ({ data }: any) => {
      const record = {
        id: `wa-msg-${storedMessages.length + 1}`,
        createdAt: new Date(Date.now() + storedMessages.length),
        ...data,
      };
      storedMessages.push(record);
      return record;
    });
    mockedPrisma.whatsAppMessage.findMany.mockImplementation(async ({ where }: any) => {
      return storedMessages
        .filter((m) => m.tenantId === where?.tenantId && m.phone === where?.phone)
        .slice(-10)
        .reverse();
    });
    mockedPrisma.whatsAppMessage.findFirst.mockImplementation(async ({ where }: any) => {
      const matches = storedMessages.filter((m) => {
        if (where?.tenantId && m.tenantId !== where.tenantId) return false;
        if (where?.phone && m.phone !== where.phone) return false;
        if (where?.direction && m.direction !== where.direction) return false;
        if (where?.content?.contains && !String(m.content || '').includes(where.content.contains)) return false;
        return true;
      });
      return matches[matches.length - 1] || null;
    });
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  describe('Meta Webhook Subscription Handshake', () => {
    it('should verify challenge when mode=subscribe and verify_token matches', () => {
      const result = WhatsAppWebhookService.verifyWebhook(
        'subscribe',
        'xonit_whatsapp_verify_token_2026',
        'challenge_123456789'
      );

      expect(result.status).toBe(200);
      expect(result.body).toBe('challenge_123456789');
    });

    it('should reject handshake with status 403 when verify_token is invalid', () => {
      const result = WhatsAppWebhookService.verifyWebhook(
        'subscribe',
        'invalid_token_xyz',
        'challenge_123456789'
      );

      expect(result.status).toBe(403);
      expect(result.body).toBe('Forbidden');
    });
  });

  describe('Inbound Payload Processing & Database Persistence', () => {
    it('should process incoming text query and log both inbound and outbound AI reply', async () => {
      const inboundPayload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: testWabaId,
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: {
                    display_phone_number: '15551234567',
                    phone_number_id: testPhoneId,
                  },
                  contacts: [
                    {
                      profile: { name: 'Unit Test Customer' },
                      wa_id: customerPhone,
                    },
                  ],
                  messages: [
                    {
                      from: customerPhone,
                      id: `wamid.test_inbound_${Date.now()}`,
                      timestamp: `${Math.floor(Date.now() / 1000)}`,
                      text: { body: 'What are your store business hours?' },
                      type: 'text',
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      await WhatsAppWebhookService.processInboundPayload(inboundPayload);

      const customer = await (prisma as any).customer.findFirst({
        where: { tenantId: testTenantId, phone: { contains: customerPhone.slice(-9) } },
      });
      expect(customer).toBeTruthy();

      const inboundMsg = await (prisma as any).whatsAppMessage.findFirst({
        where: {
          tenantId: testTenantId,
          phone: customerPhone,
          direction: 'INBOUND',
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(inboundMsg).toBeTruthy();
      expect(inboundMsg.content).toContain('store business hours');

      const outboundReply = await (prisma as any).whatsAppMessage.findFirst({
        where: {
          tenantId: testTenantId,
          phone: customerPhone,
          direction: 'OUTBOUND',
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(outboundReply).toBeTruthy();
      expect(outboundReply.content.length).toBeGreaterThan(5);
    });

    it('should process button click and dispatch instant payment link', async () => {
      const buttonPayload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: testWabaId,
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: {
                    display_phone_number: '15551234567',
                    phone_number_id: testPhoneId,
                  },
                  contacts: [
                    {
                      profile: { name: 'Unit Test Customer' },
                      wa_id: customerPhone,
                    },
                  ],
                  messages: [
                    {
                      from: customerPhone,
                      id: `wamid.test_btn_${Date.now()}`,
                      timestamp: `${Math.floor(Date.now() / 1000)}`,
                      type: 'interactive',
                      interactive: {
                        type: 'button_reply',
                        button_reply: {
                          id: 'btn_pay_lankaqr',
                          title: 'Pay LankaQR 💳',
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      await WhatsAppWebhookService.processInboundPayload(buttonPayload);

      const paymentMsg = await (prisma as any).whatsAppMessage.findFirst({
        where: {
          tenantId: testTenantId,
          phone: customerPhone,
          direction: 'OUTBOUND',
          content: { contains: 'LankaQR' },
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(paymentMsg).toBeTruthy();
      expect(paymentMsg.content).toContain('lankaqr');
    });
  });
});
