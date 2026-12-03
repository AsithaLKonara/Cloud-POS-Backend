import {
  isPlatformOperator,
  requirePlatformAdmin,
  requireRole,
  requirePermission,
  requireTenantAccess,
} from '../middlewares/auth.middleware';

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('P0.2 Auth, RBAC, Platform Operator & Tenant Isolation Guards', () => {
  const platformAdmin = {
    userId: 'sa-1',
    email: 'admin@xonit.space',
    roles: ['Super Admin'],
    permissions: ['*'],
    tenantId: null,
  };

  const tenantAdmin = {
    userId: 'ta-1',
    email: 'owner@tenant-a.com',
    roles: ['ADMIN'],
    permissions: ['orders:view'],
    tenantId: 'tenant-a',
  };

  const impersonatedTenantAdmin = {
    userId: 'ta-1',
    email: 'owner@tenant-a.com',
    roles: ['SUPER_PLATFORM_ADMIN'],
    permissions: ['*'],
    tenantId: 'tenant-a',
    isImpersonated: true,
  };

  const cashier = {
    userId: 'cashier-1',
    email: 'cashier@tenant-a.com',
    roles: ['Cashier'],
    permissions: ['pos:sales_mode', 'orders:view'],
    tenantId: 'tenant-a',
  };

  it('distinguishes true Platform Operators from single-tenant ADMIN and impersonated tokens', () => {
    expect(isPlatformOperator(platformAdmin as any)).toBe(true);
    expect(isPlatformOperator(tenantAdmin as any)).toBe(false);
    expect(isPlatformOperator(impersonatedTenantAdmin as any)).toBe(false);
    expect(isPlatformOperator(cashier as any)).toBe(false);
  });

  it('blocks tenant ADMIN from requirePlatformAdmin and requireRole(Super Admin)', () => {
    const req1: any = { user: tenantAdmin, headers: {} };
    const res1 = mockRes();
    const next1 = jest.fn();
    requirePlatformAdmin(req1, res1, next1);
    expect(next1).not.toHaveBeenCalled();
    expect(res1.statusCode).toBe(403);

    const req2: any = { user: tenantAdmin, headers: {} };
    const res2 = mockRes();
    const next2 = jest.fn();
    requireRole('Super Admin', 'SUPER_ADMIN', 'PLATFORM_ADMIN')(req2, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(403);

    const reqSA: any = { user: platformAdmin, headers: {} };
    const resSA = mockRes();
    const nextSA = jest.fn();
    requirePlatformAdmin(reqSA, resSA, nextSA);
    expect(nextSA).toHaveBeenCalledTimes(1);
  });

  it('blocks cross-tenant access on requireTenantAccess while allowing matching tenant and platform admin', () => {
    const guard = requireTenantAccess('tenantId');

    const crossReq: any = { user: tenantAdmin, params: { tenantId: 'tenant-b' }, headers: {} };
    const crossRes = mockRes();
    const crossNext = jest.fn();
    guard(crossReq, crossRes, crossNext);
    expect(crossNext).not.toHaveBeenCalled();
    expect(crossRes.statusCode).toBe(403);

    const ownReq: any = { user: tenantAdmin, params: { tenantId: 'tenant-a' }, headers: {} };
    const ownRes = mockRes();
    const ownNext = jest.fn();
    guard(ownReq, ownRes, ownNext);
    expect(ownNext).toHaveBeenCalledTimes(1);

    const saReq: any = { user: platformAdmin, params: { tenantId: 'tenant-b' }, headers: {} };
    const saRes = mockRes();
    const saNext = jest.fn();
    guard(saReq, saRes, saNext);
    expect(saNext).toHaveBeenCalledTimes(1);
  });

  it('blocks cashiers from ERP financial ledger permissions while allowing tenant admins', () => {
    const erpGuard = requirePermission('reports:view_financial');

    const cReq: any = { user: cashier, headers: {} };
    const cRes = mockRes();
    const cNext = jest.fn();
    erpGuard(cReq, cRes, cNext);
    expect(cNext).not.toHaveBeenCalled();
    expect(cRes.statusCode).toBe(403);

    const aReq: any = { user: tenantAdmin, headers: {} };
    const aRes = mockRes();
    const aNext = jest.fn();
    erpGuard(aReq, aRes, aNext);
    expect(aNext).toHaveBeenCalledTimes(1);
  });
});
