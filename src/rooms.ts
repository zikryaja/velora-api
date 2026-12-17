import { randomUUID } from 'node:crypto';
import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get,
  Headers, Param, Patch, Post, Query, NotFoundException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Payload = Record<string, unknown>;
type Access = { staff(header?: string): Promise<Staff>; assertOrigin(value?: string): void };

function payload(value: unknown, keys: string[]): Payload {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.keys(value).length || Object.keys(value).some(key => !keys.includes(key))) {
    throw new BadRequestException('Invalid fields');
  }
  return value as Payload;
}

function text(value: unknown, max: number, allowEmpty = false) {
  if (typeof value !== 'string' || value.trim().length > max || (!allowEmpty && !value.trim())) {
    throw new BadRequestException('Invalid text field');
  }
  return value.trim();
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException('Invalid number');
  }
  return value;
}

function flag(value: unknown) {
  if (typeof value !== 'boolean') throw new BadRequestException('Invalid publication flag');
  return value;
}

function price(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(value) || Number(value) <= 0) {
    throw new BadRequestException('Invalid base rate');
  }
  return value;
}

function roomTypeFields(input: unknown, create: boolean) {
  const fields = payload(input, ['slug', 'nameId', 'nameEn', 'descriptionId', 'descriptionEn', 'capacity', 'sizeM2', 'baseRate', 'published']);
  const has = (key: string) => create || Object.hasOwn(fields, key);
  const slug = has('slug') ? text(fields.slug, 100).toLowerCase() : undefined;
  if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new BadRequestException('Invalid slug');
  return {
    slug,
    nameId: has('nameId') ? text(fields.nameId, 120) : undefined,
    nameEn: has('nameEn') ? text(fields.nameEn, 120) : undefined,
    descriptionId: has('descriptionId') ? text(fields.descriptionId, 5000, true) : undefined,
    descriptionEn: has('descriptionEn') ? text(fields.descriptionEn, 5000, true) : undefined,
    capacity: has('capacity') ? integer(fields.capacity, 1, 30) : undefined,
    sizeM2: Object.hasOwn(fields, 'sizeM2') ? fields.sizeM2 === null ? null : integer(fields.sizeM2, 1, 10000) : undefined,
    baseRate: has('baseRate') ? price(fields.baseRate) : undefined,
    published: Object.hasOwn(fields, 'published') ? flag(fields.published) : undefined,
  };
}

function roomFields(input: unknown, create: boolean) {
  const fields = payload(input, ['number', 'floor', 'roomTypeId']);
  return {
    number: create || Object.hasOwn(fields, 'number') ? text(fields.number, 20).toUpperCase() : undefined,
    floor: create || Object.hasOwn(fields, 'floor') ? integer(fields.floor, -10, 200) : undefined,
    roomTypeId: create || Object.hasOwn(fields, 'roomTypeId') ? text(fields.roomTypeId, 36) : undefined,
  };
}

function roomTypeDto(type: { baseRate: Prisma.Decimal }) {
  return { ...type, baseRate: type.baseRate.toFixed(2) };
}

const roomSelect = {
  id: true, number: true, floor: true, physicalStatus: true, retiredAt: true, version: true,
  roomType: { select: {
    id: true, nameId: true, nameEn: true,
    roomImageByRoomType: { where: { roomId: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }], take: 1,
      select: { mediaId: true, altId: true, altEn: true } },
  } },
} satisfies Prisma.RoomSelect;

export function createRoomControllers(prisma: PrismaClient, access: Access) {
  async function actor(header?: string, origin?: string, write = false) {
    if (write) access.assertOrigin(origin);
    const user = await access.staff(header);
    if (user.mustChangePassword || (write && user.role !== 'ADMIN')) throw new ForbiddenException();
    return user;
  }

  async function change<T>(user: Staff, action: string, entityType: string, fn: (tx: Prisma.TransactionClient) => Promise<T & { id: string }>) {
    try {
      return await prisma.$transaction(async tx => {
        const row = await fn(tx);
        await tx.auditLog.create({ data: {
          hotelId: user.hotelId, actorId: user.id, action, entityType, entityId: row.id,
          result: 'SUCCESS', requestId: randomUUID(),
        } });
        return { data: row };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Duplicate record or concurrent change');
      }
      throw error;
    }
  }

  async function hotelDate(tx: Prisma.TransactionClient, hotelId: string) {
    const { timezone } = await tx.hotel.findUniqueOrThrow({ where: { id: hotelId }, select: { timezone: true } });
    return new Date(new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date()) + 'T00:00:00.000Z');
  }

  function pagination(rawPage?: string, rawLimit?: string) {
    const page = positiveInteger(rawPage, 1, 10000);
    const limit = positiveInteger(rawLimit, 25, 100);
    return { page, limit, skip: (page - 1) * limit, take: limit };
  }

  @Controller('room-types')
  class RoomTypeController {
    @Get()
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string) {
      const { hotelId } = await actor(cookie);
      const { page, limit, skip, take } = pagination(rawPage, rawLimit);
      const where = { hotelId };
      const [rows, total] = await prisma.$transaction([
        prisma.roomType.findMany({ where, orderBy: [{ active: 'desc' }, { nameId: 'asc' }, { id: 'asc' }], skip, take }),
        prisma.roomType.count({ where }),
      ]);
      return { data: rows.map(roomTypeDto), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Post()
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      const user = await actor(cookie, origin, true);
      const fields = roomTypeFields(body, true);
      return change(user, 'CREATE', 'ROOM_TYPE', async tx => {
        const row = await tx.roomType.create({ data: {
          hotelId: user.hotelId, slug: fields.slug!, nameId: fields.nameId!, nameEn: fields.nameEn!,
          descriptionId: fields.descriptionId!, descriptionEn: fields.descriptionEn!, capacity: fields.capacity!,
          baseRate: fields.baseRate!, sizeM2: fields.sizeM2, published: fields.published,
        } });
        return { ...row, ...roomTypeDto(row) };
      });
    }

    @Patch(':id')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      const user = await actor(cookie, origin, true);
      const fields = roomTypeFields(body, false);
      return change(user, 'UPDATE', 'ROOM_TYPE', async tx => {
        const where = { id, hotelId: user.hotelId, active: true };
        if (!(await tx.roomType.updateMany({ where, data: fields })).count) throw new NotFoundException();
        const row = await tx.roomType.findUniqueOrThrow({ where: { id, hotelId: user.hotelId } });
        return { ...row, ...roomTypeDto(row) };
      });
    }

    @Delete(':id')
    async deactivate(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      const user = await actor(cookie, origin, true);
      return change(user, 'DEACTIVATE', 'ROOM_TYPE', async tx => {
        const where = { id, hotelId: user.hotelId, active: true };
        if (!(await tx.roomType.findFirst({ where }))) throw new NotFoundException();
        if (await tx.room.count({ where: { hotelId: user.hotelId, roomTypeId: id, retiredAt: null } })) {
          throw new ConflictException('Room type has active rooms');
        }
        await tx.roomType.updateMany({ where, data: { active: false, published: false } });
        return { id };
      });
    }
  }

  @Controller('rooms')
  class RoomsController {
    @Get()
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string) {
      const { hotelId } = await actor(cookie);
      const { page, limit, skip, take } = pagination(rawPage, rawLimit);
      const where = { hotelId };
      const [data, total] = await prisma.$transaction([
        prisma.room.findMany({ where, select: roomSelect, orderBy: [{ retiredAt: 'asc' }, { number: 'asc' }, { id: 'asc' }], skip, take }),
        prisma.room.count({ where }),
      ]);
      return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Get(':id')
    async detail(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const { hotelId } = await actor(cookie);
      const row = await prisma.room.findFirst({ where: { id, hotelId }, select: roomSelect });
      if (!row) throw new NotFoundException();
      return { data: row };
    }

    @Post()
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      const user = await actor(cookie, origin, true);
      const fields = roomFields(body, true);
      return change(user, 'CREATE', 'ROOM', async tx => {
        if (!(await tx.roomType.findFirst({ where: { id: fields.roomTypeId, hotelId: user.hotelId, active: true } }))) {
          throw new NotFoundException('Room type unavailable');
        }
        return tx.room.create({
          data: { hotelId: user.hotelId, roomTypeId: fields.roomTypeId!, number: fields.number!, floor: fields.floor!,
            activeFrom: await hotelDate(tx, user.hotelId) },
          select: roomSelect,
        });
      });
    }

    @Patch(':id/condition')
    async updateCondition(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const user = await actor(cookie);
      if (!['ADMIN', 'RECEPTIONIST'].includes(user.role)) throw new ForbiddenException();
      const { physicalStatus, version, reason } = payload(body, ['physicalStatus', 'version', 'reason']);
      if (physicalStatus !== 'READY') throw new BadRequestException('Only cleaning completion is supported');
      const expectedVersion = integer(version, 0, 2147483646);
      const note = text(reason, 500);

      return change(user, 'COMPLETE_CLEANING', 'ROOM', async tx => {
        const { hotelId } = user;
        if (!(await tx.user.findFirst({ where: {
          id: user.id, hotelId, active: true, mustChangePassword: false, role: { in: ['ADMIN', 'RECEPTIONIST'] },
        }, select: { id: true } }))) throw new ForbiddenException();
        const where = { id, hotelId, retiredAt: null };
        const room = await tx.room.findFirst({ where, select: { physicalStatus: true, version: true } });
        if (!room) throw new NotFoundException();
        if (room.version !== expectedVersion || room.physicalStatus !== 'CLEANING') throw new ConflictException('Room condition changed');
        if (await tx.reservationRoom.findFirst({ where: {
          hotelId, roomId: id, checkedInAt: { not: null }, checkedOutAt: null,
        }, select: { id: true } })) throw new ConflictException('Room is occupied');
        const result = await tx.room.updateMany({
          where: { ...where, version: expectedVersion, physicalStatus: 'CLEANING' },
          data: { physicalStatus: 'READY', version: { increment: 1 } },
        });
        if (!result.count) throw new ConflictException('Room condition changed');
        await tx.roomStatusLog.create({ data: {
          hotelId, roomId: id, actorId: user.id, oldCondition: 'CLEANING', newCondition: 'READY', reason: note,
        } });
        return tx.room.findUniqueOrThrow({ where: { id, hotelId }, select: roomSelect });
      });
    }

    @Patch(':id')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      const user = await actor(cookie, origin, true);
      const fields = roomFields(body, false);
      return change(user, 'UPDATE', 'ROOM', async tx => {
        const where = { id, hotelId: user.hotelId, retiredAt: null };
        const existing = await tx.room.findFirst({ where });
        if (!existing) throw new NotFoundException();
        if (fields.roomTypeId && fields.roomTypeId !== existing.roomTypeId) {
          if (!(await tx.roomType.findFirst({ where: { id: fields.roomTypeId, hotelId: user.hotelId, active: true } }))) {
            throw new NotFoundException('Room type unavailable');
          }
          await assertNoAllocation(tx, user.hotelId, id);
        }
        await tx.room.updateMany({ where, data: { ...fields, version: { increment: 1 } } });
        return tx.room.findUniqueOrThrow({ where: { id, hotelId: user.hotelId }, select: roomSelect });
      });
    }

    @Delete(':id')
    async deactivate(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      const user = await actor(cookie, origin, true);
      return change(user, 'DEACTIVATE', 'ROOM', async tx => {
        const where = { id, hotelId: user.hotelId, retiredAt: null };
        if (!(await tx.room.findFirst({ where }))) throw new NotFoundException();
        await assertNoAllocation(tx, user.hotelId, id);
        await tx.room.updateMany({ where, data: { retiredAt: await hotelDate(tx, user.hotelId), version: { increment: 1 } } });
        return { id };
      });
    }
  }

  async function assertNoAllocation(tx: Prisma.TransactionClient, hotelId: string, roomId: string) {
    const today = await hotelDate(tx, hotelId);
    if (await tx.inventoryNight.findFirst({ where: { hotelId, roomId, stayDate: { gte: today } } }) ||
        await tx.reservationRoom.findFirst({ where: { hotelId, roomId, checkedInAt: { not: null }, checkedOutAt: null } })) {
      throw new ConflictException('Room has an active or future allocation');
    }
  }

  return [RoomTypeController, RoomsController];
}
