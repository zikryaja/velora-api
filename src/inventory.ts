import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Headers, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs } from './availability';
import { positiveInteger } from './catalog';

type Access = {
  staff(cookie?: string): Promise<{ id: string; hotelId: string; role: string; mustChangePassword: boolean }>;
  assertOrigin(origin?: string): void;
};

function range(start: unknown, end: unknown, max: number) {
  const from = dateOnly(start);
  const until = dateOnly(end);
  const length = (until.getTime() - from.getTime()) / dayMs;
  if (length < 1 || length > max) throw new BadRequestException('Invalid inventory range');
  return { from, until, length };
}

export function createInventoryController(prisma: PrismaClient, access: Access) {
  async function staff(cookie: string) {
    const actor = await access.staff(cookie);
    if (actor.mustChangePassword) throw new ForbiddenException();
    return actor;
  }

  async function read(cookie: string, query: Record<string, string | undefined>, calendar: boolean) {
    const { hotelId } = await staff(cookie);
    const { from, until } = range(query.start, query.end, 62);
    const page = positiveInteger(query.page, 1, 10000);
    const limit = positiveInteger(query.limit, 25, 100);
    const floor = query.floor === undefined ? undefined : Number(query.floor);
    if (floor !== undefined && (typeof query.floor !== 'string' || !/^-?\d+$/.test(query.floor) || !Number.isInteger(floor) || floor < -10 || floor > 200)) {
      throw new BadRequestException('Invalid floor');
    }
    const where: Prisma.RoomWhereInput = {
      hotelId, floor, roomTypeId: query.roomTypeId, activeFrom: { lt: until },
      OR: [{ retiredAt: null }, { retiredAt: { gt: from } }],
      ...(calendar ? {} : {
        activeFrom: { lte: from }, AND: [{ OR: [{ retiredAt: null }, { retiredAt: { gte: until } }] }],
        physicalStatus: { notIn: ['MAINTENANCE', 'OUT_OF_SERVICE'] },
        inventoryNightByRoom: { none: { stayDate: { gte: from, lt: until } } },
      }),
    };
    const [rows, total] = await prisma.$transaction([
      prisma.room.findMany({ where, select: {
        id: true, number: true, floor: true, physicalStatus: true, activeFrom: true, retiredAt: true,
        roomType: { select: { id: true, nameId: true, nameEn: true } },
        inventoryNightByRoom: calendar ? {
          where: { stayDate: { gte: from, lt: until } }, orderBy: { stayDate: 'asc' },
          select: { stayDate: true, kind: true },
        } : false,
      }, orderBy: [{ floor: 'asc' }, { number: 'asc' }], skip: (page - 1) * limit, take: limit }),
      prisma.room.count({ where }),
    ]);
    return { data: rows, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  @Controller('rooms')
  class InventoryController {
    @Get('availability')
    availability(@Headers('cookie') cookie: string, @Query() query: Record<string, string | undefined>) {
      return read(cookie, query, false);
    }

    @Get('calendar')
    calendar(@Headers('cookie') cookie: string, @Query() query: Record<string, string | undefined>) {
      return read(cookie, query, true);
    }

    @Post(':id/blocks')
    async block(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await staff(cookie);
      if (actor.role !== 'ADMIN') throw new ForbiddenException();
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException();
      const { start, end, reason, ...extras } = body as Record<string, unknown>;
      if (Object.keys(extras).length || typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
        throw new BadRequestException('A reason is required');
      }
      const { from, until, length } = range(start, end, 366);
      const hotelId = actor.hotelId;
      try {
        return await prisma.$transaction(async tx => {
          if (!(await tx.user.findFirst({ where: { id: actor.id, hotelId, active: true, role: 'ADMIN',
            mustChangePassword: false }, select: { id: true } }))) throw new ForbiddenException();
          const hotel = await tx.hotel.findUniqueOrThrow({ where: { id: hotelId }, select: { timezone: true } });
          const today = dateOnly(new Intl.DateTimeFormat('sv-SE', {
            timeZone: hotel.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
          }).format(new Date()));
          if (from < today) throw new BadRequestException('Cannot block past dates');
          const room = await tx.room.findFirst({ where: { id, hotelId, retiredAt: null, activeFrom: { lte: from } }, select: { version: true } });
          if (!room) throw new NotFoundException();
          if (from.getTime() === today.getTime() && await tx.reservationRoom.findFirst({ where: {
            hotelId, roomId: id, checkedInAt: { not: null }, checkedOutAt: null,
          }, select: { id: true } })) throw new ConflictException('Room is occupied');
          if (!(await tx.room.updateMany({ where: { id, hotelId, version: room.version },
            data: { version: { increment: 1 } } })).count) throw new ConflictException('Room changed');
          const block = await tx.roomBlock.create({ data: {
            hotelId, roomId: id, actorId: actor.id, startDate: from, endDate: until, reason: reason.trim(),
          }, select: { id: true } });
          await tx.inventoryNight.createMany({ data: Array.from({ length }, (_, index) => ({
            hotelId, roomId: id, roomBlockId: block.id, kind: 'BLOCK' as const, stayDate: new Date(from.getTime() + index * dayMs),
          })) });
          await tx.auditLog.create({ data: { hotelId, actorId: actor.id, action: 'CREATE_ROOM_BLOCK', entityType: 'ROOM_BLOCK',
            entityId: block.id, result: 'SUCCESS', requestId: randomUUID() } });
          return { data: { id: block.id, roomId: id, start, end } };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
          throw new ConflictException('Room inventory changed or overlaps an allocation');
        }
        throw error;
      }
    }
  }
  return InventoryController;
}
