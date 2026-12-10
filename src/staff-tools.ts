import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };

export function singleText(body: unknown, key: string, max: number) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1) {
    throw new BadRequestException('Invalid fields');
  }
  const value = (body as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException('Invalid ' + key);
  return value.trim();
}

export function createStaffTools(prisma: PrismaClient, access: Access) {
  async function staff(cookie: string) {
    const user = await access.staff(cookie);
    if (user.mustChangePassword) throw new ForbiddenException();
    return user;
  }

  @Controller('hotel/profile')
  class HotelProfileController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async read(@Headers('cookie') cookie: string) {
      const { hotelId } = await staff(cookie);
      const data = await prisma.hotel.findFirst({
        where: { id: hotelId, active: true }, select: { name: true, slug: true, timezone: true, currency: true },
      });
      if (!data) throw new NotFoundException();
      return { data };
    }

    @Patch()
    @Header('Cache-Control', 'no-store')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await staff(cookie);
      if (actor.role !== 'ADMIN') throw new ForbiddenException();
      const name = singleText(body, 'name', 120);
      try {
        return await prisma.$transaction(async tx => {
          if (!(await tx.user.findFirst({ where: { id: actor.id, hotelId: actor.hotelId, role: 'ADMIN',
            active: true, mustChangePassword: false }, select: { id: true } }))) throw new ForbiddenException();
          const updated = await tx.hotel.updateMany({ where: { id: actor.hotelId, active: true }, data: { name } });
          if (!updated.count) throw new NotFoundException();
          await tx.auditLog.create({ data: { hotelId: actor.hotelId, actorId: actor.id,
            action: 'UPDATE_PROFILE', entityType: 'HOTEL', entityId: actor.hotelId, result: 'SUCCESS', requestId: randomUUID() } });
          return { data: { name } };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw new ConflictException();
        throw error;
      }
    }
  }

  @Controller('notifications')
  class NotificationsController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string) {
      const user = await staff(cookie);
      const page = positiveInteger(rawPage, 1, 10000);
      const limit = positiveInteger(rawLimit, 25, 100);
      const where = { hotelId: user.hotelId, recipientId: user.id };
      const [data, total, unread] = await prisma.$transaction([
        prisma.notification.findMany({ where, select: { id: true, type: true, entityRef: true, createdAt: true, readAt: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit }),
        prisma.notification.count({ where }),
        prisma.notification.count({ where: { ...where, readAt: null } }),
      ]);
      return { data, meta: { page, limit, total, unread, totalPages: Math.ceil(total / limit) } };
    }

    @Patch(':id/read')
    @Header('Cache-Control', 'no-store')
    async markRead(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      access.assertOrigin(origin);
      const user = await staff(cookie);
      const where = { id, hotelId: user.hotelId, recipientId: user.id };
      await prisma.notification.updateMany({ where: { ...where, readAt: null }, data: { readAt: new Date() } });
      const data = await prisma.notification.findFirst({ where, select: { id: true, readAt: true } });
      if (!data) throw new NotFoundException();
      return { data };
    }
  }

  @Controller('search')
  class SearchController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async search(@Headers('cookie') cookie: string, @Query('q') raw: string) {
      const actor = await staff(cookie);
      if (typeof raw !== 'string' || raw.trim().length < 2 || raw.length > 120 || /[%_\\]/.test(raw)) {
        throw new BadRequestException('Search requires 2–120 plain characters');
      }
      const query = raw.trim();
      const hotelId = actor.hotelId;
      const [reservations, rooms, guests] = await Promise.all([
        prisma.reservation.findMany({ where: { hotelId, bookingCode: { startsWith: query.toUpperCase() } },
          select: { id: true, bookingCode: true, status: true }, orderBy: { bookingCode: 'asc' }, take: 8 }),
        prisma.room.findMany({ where: { hotelId, retiredAt: null, number: { startsWith: query.toUpperCase() } },
          select: { id: true, number: true, physicalStatus: true }, orderBy: { number: 'asc' }, take: 8 }),
        actor.role === 'MANAGER' ? [] : prisma.guest.findMany({ where: { hotelId, fullName: { startsWith: query } },
          select: { id: true, fullName: true }, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], take: 8 }),
      ]);
      return { data: { reservations, rooms, guests } };
    }
  }

  return [HotelProfileController, NotificationsController, SearchController];
}
