import { AuthService } from '../services/auth.service';
import prisma from '../config/prisma';
import { redisClient } from '../config/redis';
import { EmailService } from '../services/email.service';
import bcrypt from 'bcryptjs';

jest.mock('../config/prisma', () => ({
  __esModule: true,
  default: {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    refreshToken: {
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock('../config/redis', () => ({
  redisClient: {
    setex: jest.fn(),
    get: jest.fn(),
    del: jest.fn(),
    ttl: jest.fn(),
  },
}));

jest.mock('../services/email.service', () => ({
  EmailService: {
    sendPasswordResetOtp: jest.fn().mockResolvedValue({ sent: true, provider: 'smtp' }),
  },
}));

jest.mock('../services/notification.service', () => ({
  NotificationService: {
    sendBulkSms: jest.fn().mockResolvedValue({ success: true }),
  },
}));

describe('AuthService Password Reset Security (P0.1)', () => {
  let memoryRedis: Map<string, string>;

  beforeEach(() => {
    jest.clearAllMocks();
    memoryRedis = new Map();

    (redisClient.setex as jest.Mock).mockImplementation(async (key: string, _ttl: number, val: string) => {
      memoryRedis.set(key, val);
      return 'OK';
    });
    (redisClient.get as jest.Mock).mockImplementation(async (key: string) => {
      return memoryRedis.get(key) || null;
    });
    (redisClient.del as jest.Mock).mockImplementation(async (key: string) => {
      return memoryRedis.delete(key) ? 1 : 0;
    });
    (redisClient.ttl as jest.Mock).mockResolvedValue(850);
  });

  it('never leaks otp, resetToken, or email in forgotPassword response and dispatches via EmailService', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'admin@xonit.lk',
      name: 'Admin User',
      phone: null,
      status: 'ACTIVE',
    });

    const result: any = await AuthService.forgotPassword('Admin@Xonit.lk');

    expect(result.success).toBe(true);
    expect(result.otp).toBeUndefined();
    expect(result.resetToken).toBeUndefined();
    expect(result.email).toBeUndefined();
    expect(EmailService.sendPasswordResetOtp).toHaveBeenCalledTimes(1);

    const dispatchedCall = (EmailService.sendPasswordResetOtp as jest.Mock).mock.calls[0][0];
    expect(dispatchedCall.to).toBe('admin@xonit.lk');
    expect(dispatchedCall.otp).toMatch(/^\d{6}$/);
  });

  it('returns identical generic response for nonexistent and suspended accounts without dispatching email', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const nonExistent = await AuthService.forgotPassword('nobody@xonit.lk');

    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'user-2',
      email: 'suspended@xonit.lk',
      status: 'SUSPENDED',
    });
    const suspended = await AuthService.forgotPassword('suspended@xonit.lk');

    expect(nonExistent).toEqual(suspended);
    expect(EmailService.sendPasswordResetOtp).not.toHaveBeenCalled();
  });

  it('rejects resetPassword attempts when otp is missing or invalid format (prevents OTP bypass)', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'admin@xonit.lk',
      name: 'Admin User',
      status: 'ACTIVE',
    });

    await AuthService.forgotPassword('admin@xonit.lk');

    await expect(
      AuthService.resetPassword({
        email: 'admin@xonit.lk',
        newPassword: 'StrongPassword#2026',
      })
    ).rejects.toThrow('6-digit verification code is required');

    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('locks out and invalidates token after 5 incorrect OTP attempts', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'admin@xonit.lk',
      name: 'Admin User',
      status: 'ACTIVE',
    });

    await AuthService.forgotPassword('admin@xonit.lk');
    const dispatchedOtp = (EmailService.sendPasswordResetOtp as jest.Mock).mock.calls[0][0].otp;
    const wrongOtp = dispatchedOtp === '000000' ? '111111' : '000000';

    for (let i = 1; i <= 4; i++) {
      await expect(
        AuthService.resetPassword({
          email: 'admin@xonit.lk',
          otp: wrongOtp,
          newPassword: 'StrongPassword#2026',
        })
      ).rejects.toThrow('attempt(s) remaining');
    }

    await expect(
      AuthService.resetPassword({
        email: 'admin@xonit.lk',
        otp: wrongOtp,
        newPassword: 'StrongPassword#2026',
      })
    ).rejects.toThrow('Too many invalid verification attempts');

    // Token must now be invalidated even if the real OTP is supplied
    await expect(
      AuthService.resetPassword({
        email: 'admin@xonit.lk',
        otp: dispatchedOtp,
        newPassword: 'StrongPassword#2026',
      })
    ).rejects.toThrow('Invalid or expired password reset request');
  });

  it('completes password reset with valid email + OTP, hashes password, and clears Redis & refresh tokens', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'admin@xonit.lk',
      name: 'Admin User',
      status: 'ACTIVE',
    });
    (prisma.user.update as jest.Mock).mockResolvedValue({ id: 'user-1' });
    (prisma.refreshToken.deleteMany as jest.Mock).mockResolvedValue({ count: 2 });

    await AuthService.forgotPassword('admin@xonit.lk');
    const dispatchedOtp = (EmailService.sendPasswordResetOtp as jest.Mock).mock.calls[0][0].otp;

    const res = await AuthService.resetPassword({
      email: 'admin@xonit.lk',
      otp: dispatchedOtp,
      newPassword: 'StrongPassword#2026',
    });

    expect(res.success).toBe(true);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    const updatedHash = (prisma.user.update as jest.Mock).mock.calls[0][0].data.password;
    expect(await bcrypt.compare('StrongPassword#2026', updatedHash)).toBe(true);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(memoryRedis.size).toBe(0);
  });
});
