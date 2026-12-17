import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, Headers, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';
import { dateOnly, dayMs } from './availability';
import { midnight } from './dashboard';
import { findMatchingGuest } from './guest-identity';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };

const guestSelect = { id: true, fullName: true, email: true, phone: true, updatedAt: true } as const;

function inputObject(body: unknown, allowed: string[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !Object.keys(body).length || Object.keys(body).some(key => !allowed.includes(key))) {
    throw new BadRequestException('Invalid guest fields');
  }
  return body as Record<string, unknown>;
}

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException('Invalid text');
  return value.trim();
}

function email(value: unknown) {
  if (value === null) return null;
  const normalized = text(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new BadRequestException('Invalid email');
  return normalized;
}

function phone(value: unknown) {
  if (value === null) return null;
  const normalized = text(value, 32);
  if (!/^\+?[0-9 ()-]+$/.test(normalized) || normalized.replace(/\D/g, '').length < 7) {
    throw new BadRequestException('Invalid phone number');
  }
  return normalized;
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new BadRequestException('Expected the current updatedAt timestamp');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) throw new BadRequestException('Invalid timestamp');
  return date;
}

function paging(rawPage?: string, rawLimit?: string) {
  const page = positiveInteger(rawPage, 1, 10000);
  const limit = positiveInteger(rawLimit, 25, 100);
  return { page, limit, skip: (page - 1) * limit, take: limit };
}

export function createGuestAndAuditControllers(prisma: PrismaClient, access: Access) {
  async function guestStaff(cookie: string) {
    const actor = await access.staff(cookie);
    if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
    return actor;
  }

  async function mutation(actor: Staff, action: string, change: (tx: Prisma.TransactionClient) =>
    Promise<Prisma.GuestGetPayload<{ select: typeof guestSelect }>>) {
    try {
      return await prisma.$transaction(async tx => {
        if (!(await tx.user.findFirst({ where: {
          id: actor.id, hotelId: actor.hotelId, active: true, mustChangePassword: false,
          role: { in: ['ADMIN', 'RECEPTIONIST'] },
        }, select: { id: true } }))) throw new ForbiddenException();

        const guest = await change(tx);
        await tx.auditLog.create({ data: {
          hotelId: actor.hotelId, actorId: actor.id, action, entityType: 'GUEST', entityId: guest.id,
          result: 'SUCCESS', requestId: randomUUID(),
        } });
        return { data: guest };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw new ConflictException('Concurrent guest change');
      throw error;
    }
  }

  @Controller('guests')
  class GuestsController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string,
      @Query('search') search?: string) {
      const { hotelId } = await guestStaff(cookie);
      const { page, limit, skip, take } = paging(rawPage, rawLimit);
      const where = { hotelId, fullName: search === undefined ? undefined : { startsWith: text(search, 120) } };
      const [data, total] = await prisma.$transaction([
        prisma.guest.findMany({ where, select: guestSelect,
          orderBy: [{ fullName: 'asc' }, { id: 'asc' }], skip, take }),
        prisma.guest.count({ where }),
      ]);
      return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Get(':id')
    @Header('Cache-Control', 'no-store')
    async detail(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const { hotelId } = await guestStaff(cookie);
      const data = await prisma.guest.findFirst({ where: { id, hotelId }, select: {
        ...guestSelect,
        reservationByGuest: { where: { hotelId }, take: 10, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, bookingCode: true, status: true, checkInDate: true, checkOutDate: true } },
      } });
      if (!data) throw new NotFoundException();
      return { data: { ...data, reservationByGuest: data.reservationByGuest.map(row => ({
        ...row, checkInDate: row.checkInDate.toISOString().slice(0, 10), checkOutDate: row.checkOutDate.toISOString().slice(0, 10),
      })) } };
    }

    @Post()
    @Header('Cache-Control', 'no-store')
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await guestStaff(cookie);
      const fields = inputObject(body, ['fullName', 'email', 'phone']);
      const data = { hotelId: actor.hotelId, fullName: text(fields.fullName, 120),
        email: fields.email === undefined ? undefined : email(fields.email),
        phone: fields.phone === undefined ? undefined : phone(fields.phone) };
      return mutation(actor, 'CREATE_GUEST', async tx =>
        await findMatchingGuest(tx, data) ?? await tx.guest.create({ data, select: guestSelect }));
    }

    @Patch(':id')
    @Header('Cache-Control', 'no-store')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await guestStaff(cookie);
      const { updatedAt, ...fields } = inputObject(body, ['updatedAt', 'fullName', 'email', 'phone']);
      const expected = timestamp(updatedAt);
      if (!Object.keys(fields).length) throw new BadRequestException('No changes supplied');
      const data = {
        fullName: Object.hasOwn(fields, 'fullName') ? text(fields.fullName, 120) : undefined,
        email: Object.hasOwn(fields, 'email') ? email(fields.email) : undefined,
        phone: Object.hasOwn(fields, 'phone') ? phone(fields.phone) : undefined,
        updatedAt: new Date(Math.max(Date.now(), expected.getTime() + 1)),
      };
      return mutation(actor, 'UPDATE_GUEST', async tx => {
        const where = { id, hotelId: actor.hotelId };
        const result = await tx.guest.updateMany({ where: { ...where, updatedAt: expected }, data });
        if (!result.count) {
          if (!(await tx.guest.findFirst({ where, select: { id: true } }))) throw new NotFoundException();
          throw new ConflictException('Guest changed. Reload and retry.');
        }
        return tx.guest.findUniqueOrThrow({ where, select: guestSelect });
      });
    }

    @Delete(':id')
    @Header('Cache-Control', 'no-store')
    async anonymize(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      access.assertOrigin(origin);
      const actor = await guestStaff(cookie);
      if (actor.role !== 'ADMIN') throw new ForbiddenException();
      return mutation(actor, 'ANONYMIZE_GUEST', async tx => {
        const where = { id, hotelId: actor.hotelId };
        if (!(await tx.guest.findFirst({ where, select: { id: true } }))) throw new NotFoundException();
        if (await tx.reservation.count({ where: { hotelId: actor.hotelId, guestId: id } })) {
          throw new ConflictException('Guest has reservation history and requires a retention review');
        }
        return tx.guest.update({ where, data: { fullName: 'Anonymous guest', email: null, phone: null, notes: null }, select: guestSelect });
      });
    }
  }

  @Controller('audit-logs')
  class AuditController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string,
      @Query('action') rawAction?: string, @Query('entityType') rawEntity?: string, @Query('actorId') rawActor?: string,
      @Query('start') rawStart?: string, @Query('end') rawEnd?: string) {
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword || actor.role !== 'ADMIN') throw new ForbiddenException();
      const { page, limit, skip, take } = paging(rawPage, rawLimit);
      const hotelId = actor.hotelId;
      const start = rawStart === undefined ? undefined : dateOnly(rawStart);
      const end = rawEnd === undefined ? undefined : dateOnly(rawEnd);
      if (start && end && start > end) throw new BadRequestException('Invalid date range');
      const action = rawAction === undefined ? undefined : text(rawAction, 64).toUpperCase();
      const entityType = rawEntity === undefined ? undefined : text(rawEntity, 64).toUpperCase();
      const actorId = rawActor === undefined ? undefined : text(rawActor, 36);
      return prisma.$transaction(async tx => {
        let occurredAt: Prisma.DateTimeFilter | undefined;
        if (start || end) {
          const hotel = await tx.hotel.findUniqueOrThrow({ where: { id: hotelId }, select: { timezone: true } });
          occurredAt = { gte: start ? midnight(start, hotel.timezone) : undefined,
            lt: end ? midnight(new Date(end.getTime() + dayMs), hotel.timezone) : undefined };
        }
        const where = { hotelId, action, entityType, actorId, occurredAt };
        const [data, total] = await Promise.all([
          tx.auditLog.findMany({ where, select: {
            id: true, actorId: true, action: true, entityType: true, entityId: true, result: true,
            occurredAt: true, requestId: true,
          }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], skip, take }),
          tx.auditLog.count({ where }),
        ]);
        return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
      }, { isolationLevel: 'RepeatableRead' });
    }
  }

  return [GuestsController, AuditController];
}
