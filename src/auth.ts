import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Patch, Post, Res,
  UnauthorizedException, BadRequestException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { argon2id, hash, verify } from 'argon2';
import { parse, serialize } from 'cookie';
import { sign, verify as verifyJwt } from 'jsonwebtoken';
import type { PrismaClient } from './generated/prisma/client';
import { createRoomControllers } from './rooms';
import { createUsersController } from './users';
import { createCmsControllers } from './cms';
import { createBookingControllers } from './booking';
import { createFrontDeskController } from './front-desk';
import { createPaymentsController } from './payments';
import { createInvoicesController } from './invoices';
import { createDashboardController } from './dashboard';
import { createReportsController } from './reports';
import { createReservationActionsController } from './reservation-actions';
import { createHotelSettingsController } from './hotel-settings';
import { createGuestAndAuditControllers } from './guests';
import { createFacilitiesController } from './facilities';
import { createStaffTools, singleText } from './staff-tools';
import { createInventoryController } from './inventory';
import { createPaymentActionsController } from './payment-actions';
import { createMediaController } from './media';
import { createStayChangesController } from './stay-changes';
import { createRoomImageController } from './room-images';
import { createRoomTypeTranslationController } from './room-type-translation';

type Response = { append(name: string, value: string): void; setHeader(name: string, value: string): void };
const access = 'velora_access';
const refresh = 'velora_refresh';
const issuer = 'velora-api';
const audience = 'velora-staff';
const accessSeconds = 15 * 60;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export function passwordHash(password: string) {
  return hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function createAuthControllers(prisma: PrismaClient) {
  const key = process.env.JWT_SECRET;
  if (!key || Buffer.byteLength(key) < 32) throw new Error('JWT_SECRET must contain at least 32 bytes');
  const origin = new URL(process.env.APP_ORIGIN ?? 'http://localhost:5173');
  const secure = origin.protocol === 'https:';
  if (process.env.NODE_ENV === 'production' && !secure) throw new Error('APP_ORIGIN must use HTTPS');
  const dummyHash = await passwordHash(randomBytes(32).toString('hex'));

  const cookie = (response: Response, name: string, value: string, maxAge?: number) => {
    response.setHeader('Cache-Control', 'no-store');
    response.append('Set-Cookie', serialize(name, value, {
      path: '/api/v1', httpOnly: true, sameSite: 'strict', secure, maxAge,
    }));
  };

  function assertOrigin(value: string | undefined) {
    if (value !== origin.origin) throw new ForbiddenException('Invalid request origin');
  }

  async function staff(header: string | undefined) {
    const token = parse(header ?? '')[access];
    if (!token) throw new UnauthorizedException();
    let sessionId: string;
    let userId: string;
    let version: number;
    try {
      const claims = verifyJwt(token, key!, { algorithms: ['HS256'], issuer, audience });
      if (typeof claims === 'string' || typeof claims.sid !== 'string' ||
          typeof claims.sub !== 'string' || typeof claims.sv !== 'number') throw new Error();
      ({ sid: sessionId, sub: userId, sv: version } = claims);
    } catch {
      throw new UnauthorizedException();
    }

    const session = await prisma.session.findFirst({
      where: {
        id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() },
        user: { active: true, sessionVersion: version, hotel: { active: true } },
      },
      select: { user: { select: { id: true, hotelId: true, displayName: true, role: true, mustChangePassword: true } } },
    });
    if (!session) throw new UnauthorizedException();
    return session.user;
  }

  function writeSession(response: Response, sessionId: string, userId: string, version: number,
    token: string, expiresAt: Date, rememberMe: boolean) {
    cookie(response, access, sign({ sid: sessionId, sv: version }, key!, {
      algorithm: 'HS256', issuer, audience, subject: userId, expiresIn: accessSeconds,
    }), accessSeconds);
    cookie(response, refresh, token, rememberMe ? Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)) : undefined);
  }

  @Controller('auth')
  class AuthController {
    @Post('request-support')
    @HttpCode(200)
    @Throttle({ default: { limit: 3, ttl: 60_000 } })
    async requestSupport(@Headers('origin') requestOrigin: string, @Body() body: unknown) {
      assertOrigin(requestOrigin);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1) {
        throw new BadRequestException('Invalid support request');
      }
      const identifier = (body as Record<string, unknown>).identifier;
      if (typeof identifier !== 'string' || !identifier.trim() || identifier.length > 254) {
        throw new BadRequestException('Invalid support request');
      }
      const normalized = identifier.trim().toLowerCase();
      const account = await prisma.user.findFirst({
        where: { ...(normalized.includes('@') ? { email: normalized } : { username: normalized }),
          active: true, hotel: { active: true } },
        select: { id: true, hotelId: true },
      });
      if (account) {
        try {
          await prisma.$transaction(async tx => {
            const recent = await tx.notification.findFirst({ where: {
              hotelId: account.hotelId, type: 'PASSWORD_RESET_REQUEST', entityRef: account.id,
              readAt: null,
            }, select: { id: true } });
            if (recent) return;
            const admins = await tx.user.findMany({ where: {
              hotelId: account.hotelId, role: 'ADMIN', active: true, mustChangePassword: false,
              id: { not: account.id },
            }, select: { id: true } });
            if (admins.length) await tx.notification.createMany({ data: admins.map(admin => ({
              hotelId: account.hotelId, recipientId: admin.id, type: 'PASSWORD_RESET_REQUEST', entityRef: account.id,
            })) });
          }, { isolationLevel: 'Serializable' });
        } catch (error) {
          // A concurrent request can already have created the notification.
          if (!(error && typeof error === 'object' && 'code' in error && error.code === 'P2034')) throw error;
        }
      }
      // Keep the response identical for registered and unregistered identifiers.
      return { data: { accepted: true } };
    }

    @Post('login')
    @HttpCode(200)
    @Throttle({ default: { limit: 8, ttl: 60_000 } })
    async login(@Headers('origin') requestOrigin: string, @Body() body: Record<string, unknown>,
      @Res({ passthrough: true }) response: Response) {
      assertOrigin(requestOrigin);
      if (!body || typeof body !== 'object' ||
          Object.keys(body).some(name => !['identifier', 'password', 'rememberMe'].includes(name)) ||
          typeof body.identifier !== 'string' || !body.identifier.trim() || body.identifier.length > 254 ||
          typeof body.password !== 'string' || !body.password || body.password.length > 128 ||
          (body.rememberMe !== undefined && typeof body.rememberMe !== 'boolean')) {
        throw new BadRequestException('Invalid sign-in request');
      }

      const identifier = body.identifier.trim().toLowerCase();
      const user = await prisma.user.findFirst({
        where: { ...(identifier.includes('@') ? { email: identifier } : { username: identifier }),
          active: true, hotel: { active: true } },
      });
      const matches = await verify(user?.passwordHash ?? dummyHash, body.password);
      if (!user || !matches) throw new UnauthorizedException('Invalid credentials');

      const rememberMe = body.rememberMe === true;
      const expiresAt = new Date(Date.now() + (rememberMe ? 30 : 7) * 86_400_000);
      const token = randomBytes(32).toString('base64url');
      const session = await prisma.$transaction(async tx => {
        const result = await tx.user.updateMany({
          where: { id: user.id, active: true, sessionVersion: user.sessionVersion },
          data: { lastLoginAt: new Date() },
        });
        if (!result.count) throw new UnauthorizedException();
        return tx.session.create({ data: {
          userId: user.id, refreshTokenHash: digest(token), expiresAt, tokenFamily: randomUUID(), rememberMe,
        } });
      });
      writeSession(response, session.id, user.id, user.sessionVersion, token, expiresAt, rememberMe);
      return { data: { id: user.id, displayName: user.displayName, role: user.role, mustChangePassword: user.mustChangePassword } };
    }

    @Post('refresh')
    @HttpCode(204)
    async rotate(@Headers('origin') requestOrigin: string, @Headers('cookie') header: string,
      @Res({ passthrough: true }) response: Response) {
      assertOrigin(requestOrigin);
      const token = parse(header ?? '')[refresh];
      if (!token) throw new UnauthorizedException();

      const nextToken = randomBytes(32).toString('base64url');
      const now = new Date();
      const result = await prisma.$transaction(async tx => {
        const current = await tx.session.findUnique({
          where: { refreshTokenHash: digest(token) }, include: { user: { include: { hotel: true } } },
        });
        if (!current || current.expiresAt <= now || !current.user.active || !current.user.hotel.active) return null;
        const retired = await tx.session.updateMany({
          where: { id: current.id, revokedAt: null },
          data: { revokedAt: now, lastUsedAt: now },
        });
        if (!retired.count) {
          await tx.session.updateMany({
            where: { tokenFamily: current.tokenFamily, revokedAt: null }, data: { revokedAt: now },
          });
          return null;
        }
        const next = await tx.session.create({ data: {
          userId: current.userId, expiresAt: current.expiresAt, tokenFamily: current.tokenFamily,
          refreshTokenHash: digest(nextToken), rememberMe: current.rememberMe,
        } });
        return { next, version: current.user.sessionVersion };
      });
      if (!result) throw new UnauthorizedException();
      const { next, version } = result;
      writeSession(response, next.id, next.userId, version, nextToken, next.expiresAt, next.rememberMe);
    }

    @Post('logout')
    @HttpCode(204)
    async logout(@Headers('origin') requestOrigin: string, @Headers('cookie') header: string,
      @Res({ passthrough: true }) response: Response) {
      assertOrigin(requestOrigin);
      const token = parse(header ?? '')[refresh];
      if (token) await prisma.$transaction(async tx => {
        const session = await tx.session.findUnique({ where: { refreshTokenHash: digest(token) } });
        if (session) await tx.session.updateMany({
          where: { tokenFamily: session.tokenFamily, revokedAt: null }, data: { revokedAt: new Date() },
        });
      });
      cookie(response, access, '', 0);
      cookie(response, refresh, '', 0);
    }

    @Post('change-password')
    @HttpCode(204)
    @Throttle({ default: { limit: 8, ttl: 60_000 } })
    async changePassword(@Headers('origin') requestOrigin: string, @Headers('cookie') header: string,
      @Body() body: Record<string, unknown>, @Res({ passthrough: true }) response: Response) {
      assertOrigin(requestOrigin);
      const account = await staff(header);
      if (!body || typeof body !== 'object' || Object.keys(body).some(key => !['currentPassword', 'newPassword'].includes(key)) ||
          typeof body.currentPassword !== 'string' || !body.currentPassword || body.currentPassword.length > 128 ||
          typeof body.newPassword !== 'string' || body.newPassword.length < 8 || body.newPassword.length > 128 ||
          body.currentPassword === body.newPassword) throw new BadRequestException('Invalid password change request');

      const user = await prisma.user.findUniqueOrThrow({ where: { id: account.id, hotelId: account.hotelId },
        select: { passwordHash: true, sessionVersion: true } });
      if (!(await verify(user.passwordHash, body.currentPassword))) throw new UnauthorizedException('Invalid credentials');
      const nextHash = await passwordHash(body.newPassword);
      await prisma.$transaction(async tx => {
        const active = await staff(header);
        if (active.id !== account.id) throw new UnauthorizedException();
        const updated = await tx.user.updateMany({
          where: { id: account.id, hotelId: account.hotelId, active: true, sessionVersion: user.sessionVersion },
          data: { passwordHash: nextHash, mustChangePassword: false, sessionVersion: { increment: 1 } },
        });
        if (!updated.count) throw new ConflictException('Account changed');
        await tx.session.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.notification.updateMany({ where: {
          hotelId: account.hotelId, type: 'PASSWORD_RESET_REQUEST', entityRef: account.id, readAt: null,
        }, data: { readAt: new Date() } });
        await tx.auditLog.create({ data: { hotelId: account.hotelId, actorId: account.id,
          action: 'CHANGE_PASSWORD', entityType: 'USER', entityId: account.id, result: 'SUCCESS', requestId: randomUUID() } });
      });
      cookie(response, access, '', 0);
      cookie(response, refresh, '', 0);
    }

    @Patch('profile')
    @Header('Cache-Control', 'no-store')
    async profile(@Headers('origin') requestOrigin: string, @Headers('cookie') header: string, @Body() body: unknown) {
      assertOrigin(requestOrigin);
      const account = await staff(header);
      if (account.mustChangePassword) throw new ForbiddenException();
      const displayName = singleText(body, 'displayName', 120);
      const result = await prisma.user.updateMany({
        where: { id: account.id, hotelId: account.hotelId, active: true, mustChangePassword: false },
        data: { displayName },
      });
      if (!result.count) throw new UnauthorizedException();
      return { data: { id: account.id, displayName } };
    }

    @Get('me')
    async me(@Headers('cookie') header: string, @Res({ passthrough: true }) response: Response) {
      response.setHeader('Cache-Control', 'no-store');
      const { hotelId: _, ...user } = await staff(header);
      return { data: user };
    }
  }

  @Controller('staff')
  class StaffController {
    @Get('admin')
    admin(@Headers('cookie') header: string) { return this.check(header, 'ADMIN'); }

    @Get('manager')
    manager(@Headers('cookie') header: string) { return this.check(header, 'MANAGER'); }

    @Get('reception')
    reception(@Headers('cookie') header: string) { return this.check(header, 'RECEPTIONIST'); }

    private async check(header: string, role: 'ADMIN' | 'MANAGER' | 'RECEPTIONIST') {
      const user = await staff(header);
      if (user.role !== role || user.mustChangePassword) throw new ForbiddenException();
      return { data: { role: user.role } };
    }
  }

  return [
    AuthController, StaffController,
    createInventoryController(prisma, { staff, assertOrigin }),
    ...createRoomControllers(prisma, { staff, assertOrigin }),
    createUsersController(prisma, { staff, assertOrigin, passwordHash }),
    ...createCmsControllers(prisma, { staff, assertOrigin }),
    ...createBookingControllers(prisma, { staff, assertOrigin }),
    createFrontDeskController(prisma, { staff, assertOrigin }),
    createStayChangesController(prisma, { staff, assertOrigin }),
    createPaymentsController(prisma, { staff, assertOrigin }),
    createPaymentActionsController(prisma, { staff, assertOrigin }),
    createInvoicesController(prisma, staff),
    createDashboardController(prisma, staff),
    createReportsController(prisma, staff),
    createReservationActionsController(prisma, { staff, assertOrigin }),
    createHotelSettingsController(prisma, { staff, assertOrigin }),
    ...createGuestAndAuditControllers(prisma, { staff, assertOrigin }),
    createFacilitiesController(prisma, { staff, assertOrigin }),
    ...createMediaController(prisma, { staff, assertOrigin }),
    createRoomImageController(prisma, { staff, assertOrigin }),
    createRoomTypeTranslationController({ staff, assertOrigin }),
    ...createStaffTools(prisma, { staff, assertOrigin }),
  ];
}
