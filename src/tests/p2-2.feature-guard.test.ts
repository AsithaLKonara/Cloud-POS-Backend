import prisma from '../config/prisma';
import { requirePlanFeature } from '../middlewares/featureGuard.middleware';
import { resolveCanonicalFeatureKey } from '../services/feature-flag.service';

jest.mock('../config/prisma', () => ({
  __esModule: true,
  default: {
    tenant: {
      findUnique: jest.fn(),
    },
    setting: {
      findMany: jest.fn(),
    },
  },
}));

describe('P2.2 Feature-Flag & Route Guard Enforcement Unification', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.setting.findMany as jest.Mock).mockResolvedValue([]);
  });

  it('maps legacy route feature keys to canonical FEATURE_CATALOG keys', () => {
    expect(resolveCanonicalFeatureKey('DOUBLE_ENTRY_GL')).toBe('ERP_GENERAL_LEDGER');
    expect(resolveCanonicalFeatureKey('ACCOUNTS_PAYABLE')).toBe('ERP_GENERAL_LEDGER');
    expect(resolveCanonicalFeatureKey('ACCOUNTS_RECEIVABLE')).toBe('ERP_GENERAL_LEDGER');
    expect(resolveCanonicalFeatureKey('CYCLE_COUNT')).toBe('ADVANCED_STOCKTAKING');
    expect(resolveCanonicalFeatureKey('INTER_BRANCH_TRANSFER')).toBe('MULTI_BRANCH_TRANSFER');
  });

  it('blocks ENTERPRISE tenants with 403 when SuperAdmin disables the global kill-switch', async () => {
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValue({
      id: 'tenant-ent',
      name: 'Enterprise Corp',
      slug: 'ent',
      status: 'ACTIVE',
      subscriptionTier: 'ENTERPRISE',
      settings: {},
    });
    (prisma.setting.findMany as jest.Mock).mockResolvedValue([
      { key: 'flag:ERP_GENERAL_LEDGER', value: 'false' },
    ]);

    const guard = requirePlanFeature('DOUBLE_ENTRY_GL');
    const req: any = { tenantId: 'tenant-ent' };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    await guard(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'FEATURE_NOT_PERMITTED',
        canonicalFeature: 'ERP_GENERAL_LEDGER',
        source: 'GLOBAL_DISABLED',
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('honors per-tenant override grants on STARTER plans and revocations on ENTERPRISE plans', async () => {
    // Starter tenant granted MULTI_BRANCH_TRANSFER override passes INTER_BRANCH_TRANSFER guard
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'tenant-starter',
      name: 'Starter Shop',
      slug: 'starter',
      status: 'ACTIVE',
      subscriptionTier: 'STARTER',
      settings: { featureOverrides: { MULTI_BRANCH_TRANSFER: true } },
    });

    const transferGuard = requirePlanFeature('INTER_BRANCH_TRANSFER');
    const resAllow: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const nextAllow = jest.fn();

    await transferGuard({ tenantId: 'tenant-starter' } as any, resAllow, nextAllow);
    expect(nextAllow).toHaveBeenCalledTimes(1);

    // Enterprise tenant revoked GEMINI_AI_COPILOT override is blocked 403
    (prisma.tenant.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'tenant-ent-2',
      name: 'Enterprise Restricted',
      slug: 'ent-2',
      status: 'ACTIVE',
      subscriptionTier: 'ENTERPRISE',
      settings: { featureOverrides: { GEMINI_AI_COPILOT: false } },
    });

    const aiGuard = requirePlanFeature('GEMINI_AI_COPILOT');
    const resBlock: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const nextBlock = jest.fn();

    await aiGuard({ tenantId: 'tenant-ent-2' } as any, resBlock, nextBlock);
    expect(resBlock.status).toHaveBeenCalledWith(403);
    expect(resBlock.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'FEATURE_NOT_PERMITTED',
        source: 'OVERRIDE_DISABLED',
      })
    );
    expect(nextBlock).not.toHaveBeenCalled();
  });

  it('fails closed with 503 instead of bypassing guard on unexpected database failure', async () => {
    (prisma.tenant.findUnique as jest.Mock).mockRejectedValueOnce(new Error('DB timeout'));

    const guard = requirePlanFeature('CYCLE_COUNT');
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    await guard({ tenantId: 'tenant-1' } as any, res, next);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'FEATURE_GUARD_UNAVAILABLE' })
    );
    expect(next).not.toHaveBeenCalled();
  });
});
