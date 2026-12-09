import crypto from "crypto";
import bcrypt from "bcryptjs";
import { BusinessType } from "@prisma/client";
import prisma from "../config/prisma";
import { redisClient } from "../config/redis";
import { logger } from "../utils/logger";
import { generateAccessToken, generateRefreshToken, verifyRefreshToken } from "../utils/jwt";
import { AppError } from "../middlewares/errorHandler";
import { requestContext } from "../context/RequestContext";
import { validatePasswordStrength } from "../utils/password.util";
import { loyaltyService } from "./loyalty.service";
import { EmailService } from "./email.service";
import { NotificationService } from "./notification.service";

export interface RegisterInput {
  email: string;
  password: string;
  fullName?: string;
  name?: string;
  businessName?: string;
  businessType?: string;
  birthday?: string | Date | null;
  phone?: string;
  fingerprint?: string;
  tenantId?: string | null;
  tenantSlug?: string | null;
}

export interface LoginInput {
  email: string;
  password: string;
  fingerprint?: string;
  tenantId?: string | null;
  tenantSlug?: string | null;
}

export class AuthService {
  /**
   * Helper to ensure the default PUBLIC_USER role exists
   */
  private static async getOrCreatePublicUserRole() {
    let role = await prisma.role.findFirst({
      where: {
        OR: [
          { name: "PUBLIC_USER" },
          { name: "Public User" },
        ],
      },
    });

    if (!role) {
      role = await prisma.role.create({
        data: {
          name: "PUBLIC_USER",
          description: "Default customer role with public storefront and account access",
          isSystem: true,
          status: "Active",
        },
      });
    }

    return role;
  }

  /**
   * Aggregate role names and unique permission codes for a user
   */
  public static extractUserRolesAndPermissions(user: any): { roles: string[]; permissions: string[] } {
    const roles: string[] = [];
    const permissionSet = new Set<string>();

    if (user.userRoles && Array.isArray(user.userRoles)) {
      for (const ur of user.userRoles) {
        if (ur.role) {
          roles.push(ur.role.name);
          if (ur.role.permissions && Array.isArray(ur.role.permissions)) {
            for (const rp of ur.role.permissions) {
              if (rp.permission?.code) {
                permissionSet.add(rp.permission.code);
              }
            }
          }
        }
      }
    }

    return {
      roles,
      permissions: Array.from(permissionSet),
    };
  }

  /**
   * Resolves explicit tenantId from request context, explicit tenantId, or tenantSlug.
   */
  private static async resolveTenantScopeId(
    tenantId?: string | null,
    tenantSlug?: string | null
  ): Promise<string | undefined> {
    if (tenantId) return tenantId;
    if (tenantSlug && typeof (prisma as any).tenant?.findUnique === "function") {
      const t = await (prisma as any).tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true },
      });
      if (t?.id) return t.id;
    }
    return undefined;
  }

  /**
   * Resolves user records by email, optionally scoped to a specific tenant.
   * Supports both multi-tenant findMany queries and legacy unit-test mocks exposing only findUnique.
   */
  private static async findMatchingUsersByEmail(
    email: string,
    tenantId?: string | null,
    include?: any
  ): Promise<any[]> {
    const runQuery = async () => {
      if (typeof (prisma.user as any).findMany === "function") {
        const where: any = tenantId !== undefined ? { email, tenantId } : { email };
        return await prisma.user.findMany({
          where,
          ...(include ? { include } : {}),
        });
      }
      if (typeof (prisma.user as any).findUnique === "function") {
        const single = await (prisma.user as any).findUnique({
          where: { email } as any,
          ...(include ? { include } : {}),
        });
        return single ? [single] : [];
      }
      return [];
    };

    // During unscoped global login (e.g. Platform SuperAdmin), ignore any stale x-tenant-id header in RLS store
    const store = requestContext.getStore();
    if (store && tenantId === undefined) {
      return requestContext.run({ ...store, isPlatformAdmin: true, tenantId: null }, runQuery);
    }
    return runQuery();
  }

  /**
   * Public Customer Registration
   */
  static async registerPublicUser(input: RegisterInput) {
    const email = input.email.trim().toLowerCase();
    const scopedTenantId = await this.resolveTenantScopeId(input.tenantId, input.tenantSlug);
    const isCreatingBusiness = Boolean(input.businessName && input.businessName.trim());

    // Check per-tenant email uniqueness (new business provisioning creates its own distinct tenant)
    if (!isCreatingBusiness) {
      const targetScope = scopedTenantId ?? null;
      const existingMatches = await this.findMatchingUsersByEmail(email, targetScope);
      if (existingMatches.length > 0) {
        throw new AppError("An account with this email address already exists.", 400);
      }
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(input.password, salt);

    // Get default PUBLIC_USER role
    const publicRole = await this.getOrCreatePublicUserRole();

    // Parse birthday if provided
    let birthdayDate: Date | null = null;
    if (input.birthday) {
      const parsed = new Date(input.birthday);
      if (!isNaN(parsed.getTime())) {
        birthdayDate = parsed;
      }
    }

    const displayName = input.fullName || input.name || email.split("@")[0];

    // Multi-tenant business merchant registration support
    let tenantId: string | null = scopedTenantId ?? null;
    let branchId: string | null = null;
    let assignedRoleId = publicRole.id;

    if (input.businessName && input.businessName.trim()) {
      const bName = input.businessName.trim();
      const slug = bName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') || `tenant-${Date.now()}`;
      
      let finalSlug = slug;
      const existingTenant = await prisma.tenant.findUnique({ where: { slug: finalSlug } });
      if (existingTenant) {
        finalSlug = `${slug}-${Math.floor(100 + Math.random() * 900)}`;
      }

      const rawType = (input.businessType || 'RETAIL').toUpperCase().replace(/\s+/g, '_');
      const validBusinessType = Object.values(BusinessType).includes(rawType as any)
        ? (rawType as BusinessType)
        : BusinessType.RETAIL;

      const tenant = await prisma.tenant.create({
        data: {
          name: bName,
          slug: finalSlug,
          businessType: validBusinessType,
          status: 'ACTIVE',
          subscriptionTier: 'TRIAL',
        },
      });
      tenantId = tenant.id;

      // Create primary store branch
      const branch = await prisma.branch.create({
        data: {
          tenantId: tenant.id,
          name: `${bName} - Main Store`,
          code: `MAIN-01`,
          address: 'Colombo, Sri Lanka',
          type: validBusinessType as string,
        },
      });
      branchId = branch.id;

      // Assign Branch Admin role for merchant dashboard control
      const adminRole = await prisma.role.findFirst({
        where: {
          OR: [{ name: 'Branch Admin' }, { name: 'Super Admin' }, { name: 'Admin' }],
        },
      });
      if (adminRole) {
        assignedRoleId = adminRole.id;
      }
    }

    // Create User & assign role
    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        name: displayName,
        birthday: birthdayDate,
        phone: input.phone || null,
        status: "ACTIVE",
        tenantId,
        branchId,
        userRoles: {
          create: {
            roleId: assignedRoleId,
          },
        },
      },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                permissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
        branch: {
          select: { id: true, name: true, code: true },
        },
      },
    });

    // Also mirror this user to the Customer table scoped by tenant
    let customer = await prisma.customer.findFirst({
      where: tenantId ? { email, tenantId } : { email, tenantId: null },
    });
    if (customer) {
      customer = await prisma.customer.update({
        where: { id: customer.id },
        data: {
          firstName: displayName?.split(' ')[0] || "Unknown",
          lastName: displayName?.split(' ').slice(1).join(' ') || "",
          phone: input.phone || customer.phone || "0000000000",
          isGuest: false,
        },
      });
    } else {
      customer = await prisma.customer.create({
        data: {
          email,
          firstName: displayName?.split(' ')[0] || "Unknown",
          lastName: displayName?.split(' ').slice(1).join(' ') || "",
          phone: input.phone || "0000000000",
          isGuest: false,
          ...(tenantId ? { tenantId } : {}),
        },
      });
    }

    try {
      await loyaltyService.migrateGuestOrders(customer.id, customer.email, customer.phone);
    } catch (err) {
      console.error("Failed to migrate guest orders for new user:", err);
    }

    const { roles, permissions } = this.extractUserRolesAndPermissions(user);

    // Generate JWT Tokens
    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      roles,
      permissions,
      fingerprint: input.fingerprint,
    });

    const refreshToken = generateRefreshToken(user.id);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    await prisma.refreshToken.create({
      data: {
        token: refreshToken,
        userId: user.id,
        expiresAt,
      },
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        birthday: user.birthday,
        phone: user.phone,
        status: user.status,
        tenantId: user.tenantId,
        branchId: user.branchId,
        branch: user.branch,
        roles,
        permissions,
      },
      accessToken,
      refreshToken,
    };
  }

  private static hashResetOtp(resetToken: string, otp: string): string {
    return crypto.createHash("sha256").update(`${resetToken}:${otp.trim()}`).digest("hex");
  }

  /**
   * Forgot Password - generate reset token & OTP with 15m expiration.
   * Never returns secrets in API output or prevents user enumeration.
   */
  static async forgotPassword(
    emailInput: string,
    options?: { tenantId?: string | null; tenantSlug?: string | null }
  ) {
    const email = emailInput.trim().toLowerCase();
    const genericResponse = {
      success: true,
      message: "If an account exists with this email, a 6-digit verification code has been sent.",
      expiresIn: 900,
    };

    const targetTenantId = await this.resolveTenantScopeId(options?.tenantId, options?.tenantSlug);
    const candidates = await this.findMatchingUsersByEmail(email, targetTenantId);
    const user = candidates.find((u: any) => u.status !== "SUSPENDED") || candidates[0];

    if (!user || user.status === "SUSPENDED") {
      return genericResponse;
    }

    // Generate cryptographically secure 6-digit verification code & 32-byte hex token
    const otp = crypto.randomInt(100000, 1000000).toString();
    const resetToken = crypto.randomBytes(32).toString("hex");
    const otpHash = AuthService.hashResetOtp(resetToken, otp);

    const payload = JSON.stringify({
      userId: user.id,
      email: user.email,
      otpHash,
      attempts: 0,
      createdAt: new Date().toISOString(),
    });

    try {
      await redisClient.setex(`auth:pwd-reset:${resetToken}`, 900, payload);
      await redisClient.setex(`auth:pwd-reset-otp:${email}`, 900, resetToken);
    } catch (err) {
      logger.error("Failed to store password reset token in Redis", { error: err });
      throw new AppError("Password reset service is temporarily unavailable. Please try again shortly.", 503);
    }

    try {
      await EmailService.sendPasswordResetOtp({
        to: user.email,
        name: user.name,
        otp,
        expiresMinutes: 15,
      });
    } catch (err) {
      logger.error("[AuthService] Failed to dispatch password reset email", { email: user.email, error: err });
    }

    if (user.phone && process.env.SEND_LK_API_KEY) {
      try {
        await NotificationService.sendBulkSms(
          [user.phone],
          `Your XONIT password reset code is: ${otp}. Valid for 15 minutes.`
        );
      } catch (err) {
        logger.warn("[AuthService] Optional SMS dispatch failed for password reset", { error: err });
      }
    }

    logger.info(`[AuthService] Password reset verification dispatched for [${email}]`);

    return genericResponse;
  }

  /**
   * Reset Password with mandatory 6-digit OTP verification and attempt lockout
   */
  static async resetPassword(input: {
    email?: string;
    resetToken?: string;
    otp?: string;
    newPassword: string;
  }) {
    let { email, resetToken, otp, newPassword } = input;
    if (email) email = email.trim().toLowerCase();

    // Validate password strength
    const validation = validatePasswordStrength(newPassword);
    if (!validation.isValid) {
      throw new AppError(validation.message || "Password does not meet complexity requirements", 400);
    }

    const normalizedOtp = otp?.trim() || "";
    if (!/^\d{6}$/.test(normalizedOtp)) {
      throw new AppError("A valid 6-digit verification code is required.", 400);
    }

    // If resetToken not provided but email provided, look up active resetToken
    if (!resetToken && email) {
      try {
        const storedToken = await redisClient.get(`auth:pwd-reset-otp:${email}`);
        if (storedToken) resetToken = storedToken;
      } catch (err) {
        logger.warn("Redis lookup failed for reset OTP", { error: err });
      }
    }

    if (!resetToken) {
      throw new AppError("Invalid or expired password reset request. Please request a new code.", 400);
    }

    const tokenKey = `auth:pwd-reset:${resetToken}`;
    let rawPayload: string | null = null;
    try {
      rawPayload = await redisClient.get(tokenKey);
    } catch (err) {
      logger.error("Redis error fetching reset token", { error: err });
    }

    if (!rawPayload) {
      throw new AppError("Reset code or token has expired or is invalid. Please request a new code.", 400);
    }

    const tokenData = JSON.parse(rawPayload);

    if (email && tokenData.email && tokenData.email !== email) {
      throw new AppError("Verification code does not match the provided email address.", 400);
    }

    const MAX_OTP_ATTEMPTS = 5;
    const currentAttempts = typeof tokenData.attempts === "number" ? tokenData.attempts : 0;
    if (currentAttempts >= MAX_OTP_ATTEMPTS) {
      await redisClient.del(tokenKey).catch(() => {});
      if (tokenData.email) {
        await redisClient.del(`auth:pwd-reset-otp:${tokenData.email}`).catch(() => {});
      }
      throw new AppError("Too many invalid verification attempts. Please request a new code.", 429);
    }

    // Constant-time comparison against hashed OTP
    const candidateHex = AuthService.hashResetOtp(resetToken, normalizedOtp);
    const storedHex = String(tokenData.otpHash || "");
    const candidateBuf = Buffer.from(candidateHex, "hex");
    const storedBuf = Buffer.from(storedHex, "hex");
    const isOtpValid =
      storedBuf.length > 0 &&
      candidateBuf.length === storedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, storedBuf);

    if (!isOtpValid) {
      const nextAttempts = currentAttempts + 1;
      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await redisClient.del(tokenKey).catch(() => {});
        if (tokenData.email) {
          await redisClient.del(`auth:pwd-reset-otp:${tokenData.email}`).catch(() => {});
        }
        throw new AppError("Too many invalid verification attempts. Please request a new code.", 429);
      }

      try {
        const remainingTtl = typeof redisClient.ttl === "function" ? await redisClient.ttl(tokenKey) : 900;
        await redisClient.setex(
          tokenKey,
          remainingTtl > 0 ? remainingTtl : 900,
          JSON.stringify({ ...tokenData, attempts: nextAttempts })
        );
      } catch (err) {
        logger.warn("Failed to increment failed OTP attempts in Redis", { error: err });
      }

      throw new AppError(
        `Invalid 6-digit verification code. ${MAX_OTP_ATTEMPTS - nextAttempts} attempt(s) remaining.`,
        400
      );
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    // Update user in database
    await prisma.user.update({
      where: { id: tokenData.userId },
      data: {
        password: hashedPassword,
      },
    });

    // Cleanup Redis keys
    try {
      await redisClient.del(`auth:pwd-reset:${resetToken}`);
      if (tokenData.email) {
        await redisClient.del(`auth:pwd-reset-otp:${tokenData.email}`);
      }
    } catch (err) {
      logger.warn("Failed to clean up Redis reset keys", { error: err });
    }

    // Invalidate old refresh tokens
    try {
      await prisma.refreshToken.deleteMany({
        where: { userId: tokenData.userId },
      });
    } catch (err) {
      logger.warn("Failed to invalidate refresh tokens on password reset", { error: err });
    }

    logger.info(`[AuthService] Password reset successfully completed for user [${tokenData.email}]`);

    return {
      success: true,
      message: "Password updated successfully. You can now sign in with your new credentials.",
    };
  }

  /**
   * User Login (supports per-tenant email scoping cleanly)
   */
  static async loginUser(input: LoginInput) {
    const email = input.email.trim().toLowerCase();
    const targetTenantId = await this.resolveTenantScopeId(input.tenantId, input.tenantSlug);

    const candidates = await this.findMatchingUsersByEmail(email, targetTenantId, {
      userRoles: {
        include: {
          role: {
            include: {
              permissions: {
                include: {
                  permission: true,
                },
              },
            },
          },
        },
      },
      branch: {
        select: { id: true, name: true, code: true },
      },
      tenant: {
        select: { id: true, name: true, slug: true, businessType: true },
      },
    });

    if (!candidates || candidates.length === 0) {
      throw new AppError("Invalid email or password.", 401);
    }

    const passwordMatched: any[] = [];
    for (const candidate of candidates) {
      const ok = await bcrypt.compare(input.password, candidate.password);
      if (ok) {
        passwordMatched.push(candidate);
      }
    }

    if (passwordMatched.length === 0) {
      throw new AppError("Invalid email or password.", 401);
    }

    const activeMatched = passwordMatched.filter((u) => u.status !== "SUSPENDED");
    if (activeMatched.length === 0) {
      throw new AppError("Your account has been suspended. Please contact support.", 403);
    }

    if (activeMatched.length > 1) {
      throw new AppError(
        "Multiple workspaces match this account. Please sign in from your store subdomain or provide your workspace slug.",
        409,
        true,
        "TENANT_SELECTION_REQUIRED"
      );
    }

    const user = activeMatched[0];

    const { roles, permissions } = this.extractUserRolesAndPermissions(user);

    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      roles,
      permissions,
      fingerprint: input.fingerprint,
      tenantId: user.tenantId || null,
      tenantSlug: user.tenant?.slug || null,
      branchId: user.branchId || null,
    });

    const refreshToken = generateRefreshToken(user.id);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // Clean old expired tokens and store new
    try {
      await prisma.refreshToken.deleteMany({
        where: {
          userId: user.id,
          expiresAt: { lt: new Date() },
        },
      });
    } catch {
      // Ignore
    }

    await prisma.refreshToken.create({
      data: {
        token: refreshToken,
        userId: user.id,
        expiresAt,
      },
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        birthday: user.birthday,
        phone: user.phone,
        status: user.status,
        tenantId: user.tenantId,
        tenant: user.tenant,
        branchId: user.branchId,
        branch: user.branch,
        roles,
        permissions,
      },
      accessToken,
      refreshToken,
    };
  }

  /**
   * Refresh Access Token
   */
  static async refreshAccessToken(token: string, fingerprint?: string) {
    if (!token) {
      throw new AppError("Refresh token is required.", 400);
    }

    let payload: { userId: string };
    try {
      payload = verifyRefreshToken(token);
    } catch (err) {
      throw new AppError("Invalid or expired refresh token.", 401);
    }

    const stored = await prisma.refreshToken.findUnique({
      where: { token },
      include: {
        user: {
          include: {
            userRoles: {
              include: {
                role: {
                  include: {
                    permissions: {
                      include: {
                        permission: true,
                      },
                    },
                  },
                },
              },
            },
            branch: {
              select: { id: true, name: true, code: true },
            },
            tenant: {
              select: { id: true, name: true, slug: true, businessType: true },
            },
          },
        },
      },
    });

    if (!stored || stored.expiresAt < new Date()) {
      throw new AppError("Refresh token has expired or is invalid.", 401);
    }

    const user = stored.user;
    if (user.status === "SUSPENDED") {
      throw new AppError("User account is suspended.", 403);
    }

    const { roles, permissions } = this.extractUserRolesAndPermissions(user);

    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      roles,
      permissions,
      fingerprint,
      tenantId: user.tenantId || null,
      tenantSlug: user.tenant?.slug || null,
      branchId: user.branchId || null,
    });

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        tenantId: user.tenantId,
        tenant: user.tenant,
        branchId: user.branchId,
        branch: user.branch,
        roles,
        permissions,
      },
    };
  }

  /**
   * Logout (revoke refresh token)
   */
  static async logoutUser(token?: string, userId?: string) {
    if (token) {
      await prisma.refreshToken.deleteMany({
        where: { token },
      });
    } else if (userId) {
      await prisma.refreshToken.deleteMany({
        where: { userId },
      });
    }

    return { success: true, message: "Logged out successfully." };
  }

  /**
   * Get Current User Profile & Permissions
   */
  static async getMe(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        tenant: {
          select: { id: true, name: true, slug: true, businessType: true, subscriptionTier: true },
        },
        branch: {
          select: { id: true, name: true, code: true },
        },
        userRoles: {
          include: {
            role: {
              include: {
                permissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new AppError("User not found.", 404);
    }

    const { roles, permissions } = this.extractUserRolesAndPermissions(user);

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      birthday: user.birthday,
      phone: user.phone,
      status: user.status,
      tenantId: user.tenantId,
      tenant: user.tenant,
      branchId: user.branchId,
      branch: user.branch,
      roles,
      permissions,
      createdAt: user.createdAt,
    };
  }
}
