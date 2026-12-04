import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { AuthService } from '../services/auth.service';
import { tenantMiddleware } from '../middlewares/tenant.middleware';
import { generateAccessToken } from '../utils/jwt';
import { requestContext } from '../context/RequestContext';
import prisma from '../config/prisma';

jest.mock('../config/prisma', () => ({
  __esModule: true,
  default: {
    user: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    customer: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    tenant: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    role: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    refreshToken: {
      create: jest.fn(),
    },
  },
}));

jest.mock('../services/loyalty.service', () => ({
  loyaltyService: {
    migrateGuestOrders: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../config/redis', () => ({
  redisClient: {
    setex: jest.fn().mockResolvedValue('OK'),
    get: jest.fn().mockResolvedValue(null),
    del: jest.fn().mockResolvedValue(1),
  },
}));

describe('P2.1 Per-Tenant User Emails, Complete RLS Coverage & Early JWT Tenant Context', () => {
  beforeAll(() => {
    if (!process.env.JWT_PRIVATE_KEY || !process.env.JWT_PUBLIC_KEY) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      process.env.JWT_PRIVATE_KEY = Buffer.from(privateKey).toString('base64');
      process.env.JWT_PUBLIC_KEY = Buffer.from(publicKey).toString('base64');
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.refreshToken.create as jest.Mock).mockResolvedValue({ id: 'rt-1' });
    (prisma.customer.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.customer.create as jest.Mock).mockResolvedValue({ id: 'cust-1', email: 'shopper@xonit.lk', phone: '0000000000' });
  });

  it('logs into distinct tenant accounts sharing one email via tenantSlug or distinct passwords, and returns 409 on ambiguous credentials', async () => {
    const hashAlpha = await bcrypt.hash('AlphaPass@2026', 6);
    const hashBeta = await bcrypt.hash('BetaPass@2026', 6);
    const sharedHash = await bcrypt.hash('SamePass@2026', 6);

    const userAlpha = {
      id: 'u-alpha',
      email: 'owner@chain.lk',
      password: hashAlpha,
      name: 'Chain Owner (Alpha)',
      status: 'ACTIVE',
      tenantId: 'tenant-alpha',
      branchId: 'branch-alpha',
      tenant: { id: 'tenant-alpha', name: 'Alpha Store', slug: 'alpha', businessType: 'RETAIL' },
      branch: { id: 'branch-alpha', name: 'Main', code: 'A1' },
      userRoles: [{ role: { name: 'ADMIN', permissions: [] } }],
    };

    const userBeta = {
      id: 'u-beta',
      email: 'owner@chain.lk',
      password: hashBeta,
      name: 'Chain Owner (Beta)',
      status: 'ACTIVE',
      tenantId: 'tenant-beta',
      branchId: 'branch-beta',
      tenant: { id: 'tenant-beta', name: 'Beta Store', slug: 'beta', businessType: 'RETAIL' },
      branch: { id: 'branch-beta', name: 'Main', code: 'B1' },
      userRoles: [{ role: { name: 'ADMIN', permissions: [] } }],
    };

    // 1. Scoped login by tenantSlug='beta' fetches only Beta user
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'tenant-beta' });
    (prisma.user.findMany as jest.Mock).mockResolvedValueOnce([userBeta]);

    const betaLogin = await AuthService.loginUser({
      email: 'owner@chain.lk',
      password: 'BetaPass@2026',
      tenantSlug: 'beta',
    });

    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: 'owner@chain.lk', tenantId: 'tenant-beta' },
      })
    );
    expect(betaLogin.user.id).toBe('u-beta');
    expect(betaLogin.user.tenantId).toBe('tenant-beta');

    // 2. Unscoped login with password matching only Alpha resolves Alpha cleanly
    (prisma.user.findMany as jest.Mock).mockResolvedValueOnce([userAlpha, userBeta]);
    const alphaLogin = await AuthService.loginUser({
      email: 'owner@chain.lk',
      password: 'AlphaPass@2026',
    });
    expect(alphaLogin.user.id).toBe('u-alpha');

    // 3. Unscoped login when same email + same password exist on 2 tenants throws 409 TENANT_SELECTION_REQUIRED
    (prisma.user.findMany as jest.Mock).mockResolvedValueOnce([
      { ...userAlpha, password: sharedHash },
      { ...userBeta, password: sharedHash },
    ]);
    await expect(
      AuthService.loginUser({
        email: 'owner@chain.lk',
        password: 'SamePass@2026',
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'TENANT_SELECTION_REQUIRED',
    });
  });

  it('allows registering a user with an existing email into a different tenant while blocking duplicates in the same tenant', async () => {
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValue({ id: 'tenant-beta' });
    (prisma.user.findMany as jest.Mock).mockResolvedValueOnce([]);
    (prisma.role.findFirst as jest.Mock).mockResolvedValue({ id: 'role-public', name: 'PUBLIC_USER' });
    (prisma.user.create as jest.Mock).mockResolvedValue({
      id: 'u-new-beta',
      email: 'shopper@xonit.lk',
      name: 'Shopper',
      tenantId: 'tenant-beta',
      branchId: null,
      userRoles: [{ role: { name: 'PUBLIC_USER', permissions: [] } }],
      branch: null,
      tenant: { id: 'tenant-beta', slug: 'beta', name: 'Beta Store', businessType: 'RETAIL' },
    });

    const created = await AuthService.registerPublicUser({
      email: 'shopper@xonit.lk',
      password: 'StrongPassword123!',
      tenantSlug: 'beta',
    });
    expect(created.user.tenantId).toBe('tenant-beta');

    // Same email inside the SAME tenant is blocked
    (prisma.user.findMany as jest.Mock).mockResolvedValueOnce([{ id: 'u-new-beta', tenantId: 'tenant-beta' }]);
    await expect(
      AuthService.registerPublicUser({
        email: 'shopper@xonit.lk',
        password: 'StrongPassword123!',
        tenantSlug: 'beta',
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('resolves JWT tenant context early in tenantMiddleware and blocks non-admin cross-tenant header spoofing', async () => {
    const token = generateAccessToken({
      userId: 'user-a1',
      email: 'cashier@alpha.lk',
      roles: ['CASHIER'],
      permissions: ['pos:sales_mode'],
      tenantId: 'tenant-alpha',
      tenantSlug: 'alpha',
      branchId: 'branch-a1',
    });

    // 1. Authenticated Bearer request without tenant header establishes RequestContext in tenantMiddleware
    const req: any = {
      headers: { authorization: `Bearer ${token}`, host: 'api.xonitspace.com' },
      cookies: {},
      query: {},
      body: {},
    };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    let capturedStore: any = null;
    await tenantMiddleware(req, res, () => {
      capturedStore = requestContext.getStore();
    });

    expect(req.tenantId).toBe('tenant-alpha');
    expect(req.tenantSlug).toBe('alpha');
    expect(capturedStore?.tenantId).toBe('tenant-alpha');
    expect(capturedStore?.userId).toBe('user-a1');

    // 2. Spoofing x-tenant-id header targeting another tenant rejects 403 immediately
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'tenant-beta',
      slug: 'beta',
      status: 'ACTIVE',
    });
    const spoofReq: any = {
      headers: {
        authorization: `Bearer ${token}`,
        'x-tenant-id': 'tenant-beta',
        host: 'api.xonitspace.com',
      },
      cookies: {},
      query: {},
      body: {},
    };
    const spoofRes: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const spoofNext = jest.fn();

    await tenantMiddleware(spoofReq, spoofRes, spoofNext);

    expect(spoofRes.status).toHaveBeenCalledWith(403);
    expect(spoofNext).not.toHaveBeenCalled();
  });

  it('enforces complete RLS coverage across all tenantId models and child relation models in prisma.ts & schema.prisma', () => {
    const backendRoot = path.resolve(__dirname, '../..');
    const schemaSrc = fs.readFileSync(path.join(backendRoot, 'prisma/schema.prisma'), 'utf8');
    const prismaConfigSrc = fs.readFileSync(path.join(backendRoot, 'src/config/prisma.ts'), 'utf8');

    // User schema uses per-tenant compound unique key instead of global email @unique
    expect(schemaSrc).toContain('@@unique([email, tenantId])');
    expect(schemaSrc).not.toMatch(/model\s+User\s+\{[^}]*email\s+String\s+@unique/);

    // Verify P2.1 required models exist in TENANT_SCOPED_MODELS
    for (const modelName of ['User', 'WhatsAppMessage', 'ProductSerial', 'WarrantyClaim', 'SupportTicket']) {
      expect(prismaConfigSrc).toContain(`'${modelName}'`);
    }

    // Verify P2.1 child models exist in CHILD_RELATION_SCOPING
    for (const childModel of [
      'InventoryTransaction',
      'PurchaseOrderItem',
      'WishlistItem',
      'LoyaltyTransaction',
      'WarrantyClaimLog',
      'SupportTicketMessage',
      'SupportTicketAttachment',
      'SupportTicketActivityLog',
      'WebhookDeliveryLog',
      'Address',
      'Review',
      'RefreshToken',
      'UserRole',
    ]) {
      expect(prismaConfigSrc).toContain(`${childModel}:`);
    }
  });
});
