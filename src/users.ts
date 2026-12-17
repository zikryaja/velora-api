import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, Headers, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Prisma, Role, type PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';

type Actor = { id: string; hotelId: string; role: Role; mustChangePassword: boolean };
const select = { id: true, username: true, email: true, displayName: true, role: true, active: true } as const;

function fields(body: unknown, allowed: string[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !Object.keys(body).length || Object.keys(body).some(key => !allowed.includes(key))) {
    throw new BadRequestException('Invalid fields');
  }
  return body as Record<string, unknown>;
}

function string(value: unknown, min: number, max: number) {
  if (typeof value !== 'string' || value.length < min || value.length > max) throw new BadRequestException('Invalid text');
  return value;
}

function role(value: unknown): Role {
  if (!Object.values(Role).some(item => item === value)) throw new BadRequestException('Invalid role');
  return value as Role;
}

export function createUsersController(prisma: PrismaClient, access: {
  staff(header?: string): Promise<Actor>;
  assertOrigin(origin?: string): void;
  passwordHash(password: string): Promise<string>;
}) {
  async function admin(cookie: string) {
    const actor = await access.staff(cookie);
    if (actor.role !== Role.ADMIN || actor.mustChangePassword) throw new ForbiddenException();
    return actor;
  }

  async function mutation<T extends { id: string }>(actor: Actor, action: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      const data = await prisma.$transaction(async tx => {
        const current = await tx.user.findFirst({ where: {
          id: actor.id, hotelId: actor.hotelId, role: Role.ADMIN, active: true, mustChangePassword: false,
        } });
        if (!current) throw new ForbiddenException();
        const row = await work(tx);
        await tx.auditLog.create({ data: { hotelId: actor.hotelId, actorId: actor.id, action,
          entityType: 'USER', entityId: row.id, result: 'SUCCESS', requestId: randomUUID() } });
        return row;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      return { data };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Duplicate account or concurrent change');
      }
      throw error;
    }
  }

  async function change(actor: Actor, id: string, next: { role?: Role; active?: boolean }) {
    return mutation(actor, 'UPDATE_ACCOUNT_ACCESS', async tx => {
      const where = { id, hotelId: actor.hotelId };
      const target = await tx.user.findFirst({ where, select });
      if (!target) throw new NotFoundException();
      const nextRole = next.role ?? target.role;
      const active = next.active ?? target.active;
      if (target.role === Role.ADMIN && target.active && (nextRole !== Role.ADMIN || !active)) {
        const admins = await tx.user.count({ where: { hotelId: actor.hotelId, active: true, role: Role.ADMIN, mustChangePassword: false } });
        if (admins <= 1) throw new ConflictException('At least one active admin is required');
      }
      if (target.role === nextRole && target.active === active) return target;
      const updated = await tx.user.update({
        where, data: { role: nextRole, active, sessionVersion: { increment: 1 } }, select,
      });
      await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      return updated;
    });
  }

  @Controller('users')
  class UsersController {
    @Get('password-requests')
    @Header('Cache-Control', 'no-store')
    async passwordRequests(@Headers('cookie') cookie: string) {
      const actor = await admin(cookie);
      const requests = await prisma.notification.findMany({ where: {
        hotelId: actor.hotelId, recipientId: actor.id, type: 'PASSWORD_RESET_REQUEST', readAt: null,
      }, select: { entityRef: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 });
      const accounts = await prisma.user.findMany({ where: {
        hotelId: actor.hotelId, active: true, id: { in: requests.map(request => request.entityRef), not: actor.id },
      }, select });
      const byId = new Map(accounts.map(account => [account.id, account]));
      const seen = new Set<string>();
      return { data: requests.flatMap(request => {
        const account = byId.get(request.entityRef);
        if (!account || seen.has(account.id)) return [];
        seen.add(account.id);
        return [{ account, createdAt: request.createdAt }];
      }) };
    }

    @Get()
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string) {
      const { hotelId } = await admin(cookie);
      const page = positiveInteger(rawPage, 1, 10000);
      const limit = positiveInteger(rawLimit, 25, 100);
      const where = { hotelId };
      const [data, total] = await prisma.$transaction([
        prisma.user.findMany({ where, select, skip: (page - 1) * limit, take: limit, orderBy: { username: 'asc' } }),
        prisma.user.count({ where }),
      ]);
      return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Get(':id')
    @Header('Cache-Control', 'no-store')
    async detail(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const { hotelId } = await admin(cookie);
      const data = await prisma.user.findFirst({ where: { id, hotelId }, select });
      if (!data) throw new NotFoundException();
      return { data };
    }

    @Post()
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await admin(cookie);
      const input = fields(body, ['displayName', 'username', 'email', 'password', 'role']);
      const displayName = string(typeof input.displayName === 'string' ? input.displayName.trim() : input.displayName, 1, 120);
      const username = string(input.username, 3, 64).toLowerCase();
      const email = string(input.email, 3, 254).toLowerCase();
      if (!/^[a-z0-9._-]+$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new BadRequestException('Invalid username or email');
      }
      const accountRole = role(input.role);
      const passwordHash = await access.passwordHash(string(input.password, 8, 128));
      return mutation(actor, 'CREATE_ACCOUNT', tx => tx.user.create({
        data: { hotelId: actor.hotelId, displayName, username, email, passwordHash, role: accountRole, mustChangePassword: true }, select,
      }));
    }

    @Patch(':id')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await admin(cookie);
      const input = fields(body, ['role']);
      return change(actor, id, { role: role(input.role) });
    }

    @Post(':id/reset-password')
    async reset(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await admin(cookie);
      if (actor.id === id) throw new ConflictException('Use the password change form for your own account');
      const input = fields(body, ['password']);
      const passwordHash = await access.passwordHash(string(input.password, 8, 128));
      return mutation(actor, 'RESET_PASSWORD', async tx => {
        const where = { id, hotelId: actor.hotelId, active: true };
        if (!(await tx.user.updateMany({ where, data: {
          passwordHash, mustChangePassword: true, sessionVersion: { increment: 1 },
        } })).count) throw new NotFoundException();
        await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.notification.updateMany({ where: {
          hotelId: actor.hotelId, type: 'PASSWORD_RESET_REQUEST', entityRef: id, readAt: null,
        }, data: { readAt: new Date() } });
        return { id };
      });
    }

    @Delete(':id')
    async disable(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      access.assertOrigin(origin);
      return change(await admin(cookie), id, { active: false });
    }
  }
  return UsersController;
}
