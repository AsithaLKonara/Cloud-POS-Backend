import { isOriginAllowed } from '../config/cors';
import { TEST_ALWAYS_PASS_SECRET, verifyTurnstile } from '../middlewares/turnstile.middleware';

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

describe('P0.4 CORS Allowlist & Cloudflare Turnstile Hardening', () => {
  const ORIGINAL_ENV = { ...process.env };
  const ORIGINAL_FETCH = global.fetch;

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    global.fetch = ORIGINAL_FETCH;
  });

  it('rejects untrusted external origins in production and allows trusted HTTPS platform subdomains', () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOWED_ORIGINS = 'https://erp.xonitspace.com,https://pos.xonitspace.com';

    expect(isOriginAllowed('https://evil-attacker.com')).toBe(false);
    expect(isOriginAllowed('https://evilxonitspace.com')).toBe(false);
    expect(isOriginAllowed('http://store-a.xonitspace.com')).toBe(false); // HTTP blocked on subdomains in prod
    expect(isOriginAllowed('http://localhost:3000')).toBe(false); // localhost blocked in prod unless listed

    expect(isOriginAllowed('https://erp.xonitspace.com')).toBe(true);
    expect(isOriginAllowed('https://store-a.xonitspace.com')).toBe(true);
    expect(isOriginAllowed(undefined)).toBe(true);
  });

  it('allows localhost and LAN POS origins in non-production environments', () => {
    process.env.NODE_ENV = 'development';
    expect(isOriginAllowed('http://localhost:3000')).toBe(true);
    expect(isOriginAllowed('http://192.168.1.50:3000')).toBe(true);
    expect(isOriginAllowed('https://evil-attacker.com')).toBe(false);
  });

  it('fails closed in production when Turnstile secret is missing, token is empty, or test secret is rejected by TURNSTILE_REQUIRE_LIVE', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_CAPTCHA = 'true';
    delete process.env.TURNSTILE_SECRET_KEY;

    const req1: any = { body: { turnstileToken: 'tok' }, ip: '1.2.3.4' };
    const res1 = mockRes();
    const next1 = jest.fn();
    await verifyTurnstile(req1, res1, next1);
    expect(next1).not.toHaveBeenCalled();
    expect(res1.statusCode).toBe(503);

    process.env.TURNSTILE_SECRET_KEY = TEST_ALWAYS_PASS_SECRET;
    process.env.TURNSTILE_REQUIRE_LIVE = 'true';
    const req2: any = { body: { turnstileToken: 'tok' }, ip: '1.2.3.4' };
    const res2 = mockRes();
    const next2 = jest.fn();
    await verifyTurnstile(req2, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(503);

    delete process.env.TURNSTILE_REQUIRE_LIVE;
    const req3: any = { body: {}, ip: '1.2.3.4' };
    const res3 = mockRes();
    const next3 = jest.fn();
    await verifyTurnstile(req3, res3, next3);
    expect(next3).not.toHaveBeenCalled();
    expect(res3.statusCode).toBe(403);
  });

  it('verifies valid Turnstile tokens against siteverify and fails closed on upstream outage unless TURNSTILE_FAIL_OPEN=true', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_CAPTCHA = 'true';
    process.env.TURNSTILE_SECRET_KEY = '0x4AAAAAA_REAL_SECRET_KEY_TEST';

    global.fetch = jest.fn().mockResolvedValueOnce({
      json: async () => ({ success: true }),
    } as any);
    const nextOk = jest.fn();
    await verifyTurnstile({ body: { turnstileToken: 'valid-tok' }, ip: '1.2.3.4' } as any, mockRes(), nextOk);
    expect(nextOk).toHaveBeenCalledTimes(1);

    global.fetch = jest.fn().mockRejectedValueOnce(new Error('network error'));
    const resErr = mockRes();
    const nextErr = jest.fn();
    await verifyTurnstile({ body: { turnstileToken: 'valid-tok' }, ip: '1.2.3.4' } as any, resErr, nextErr);
    expect(nextErr).not.toHaveBeenCalled();
    expect(resErr.statusCode).toBe(503);
  });
});
