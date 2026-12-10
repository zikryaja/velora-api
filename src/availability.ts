import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import type { Prisma, PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';

export const dayMs = 86_400_000;

export function dateOnly(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException('Invalid stay date');
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new BadRequestException('Invalid stay date');
  return date;
}

export function eligibleRooms(checkIn: Date, checkOut: Date): Prisma.RoomWhereInput {
  return {
    activeFrom: { lte: checkIn }, retiredAt: null,
    physicalStatus: { notIn: ['OUT_OF_SERVICE', 'MAINTENANCE'] },
    inventoryNightByRoom: { none: { stayDate: { gte: checkIn, lt: checkOut } } },
  };
}

export function createAvailabilityController(prisma: PrismaClient) {
  @Controller('public/availability')
  class AvailabilityController {
    @Get()
    async search(@Query('checkIn') rawIn: string, @Query('checkOut') rawOut: string,
      @Query('adults') rawAdults?: string, @Query('children') rawChildren?: string, @Query('roomCount') rawRooms?: string) {
      const checkIn = dateOnly(rawIn);
      const checkOut = dateOnly(rawOut);
      const adults = positiveInteger(rawAdults, 1, 300);
      const children = rawChildren === undefined || rawChildren === '0' ? 0 : positiveInteger(rawChildren, 0, 300);
      const roomCount = positiveInteger(rawRooms, 1, 10);
      const nights = (checkOut.getTime() - checkIn.getTime()) / dayMs;
      if (adults < roomCount || nights < 1) throw new BadRequestException('Invalid dates or guest count');

      const hotel = await prisma.hotel.findFirst({
        where: { active: true }, orderBy: { id: 'asc' },
        select: { id: true, timezone: true, settings: { select: { maxStayNights: true } } },
      });
      if (!hotel) return { data: [] };
      const today = dateOnly(new Intl.DateTimeFormat('sv-SE', {
        timeZone: hotel.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date()));
      if (checkIn < today || nights > (hotel.settings?.maxStayNights ?? 30)) {
        throw new BadRequestException('Stay dates are outside the allowed range');
      }

      const types = await prisma.roomType.findMany({
        where: { hotelId: hotel.id, published: true, active: true, capacity: { gte: Math.ceil((adults + children) / roomCount) } },
        select: {
          id: true, slug: true, nameId: true, nameEn: true, capacity: true, baseRate: true,
          _count: { select: { roomByRoomType: { where: eligibleRooms(checkIn, checkOut) } } },
        },
        orderBy: [{ baseRate: 'asc' }, { id: 'asc' }],
      });
      return { data: types.filter(type => type._count.roomByRoomType >= roomCount).map(({ _count, ...type }) => ({
        ...type, baseRate: type.baseRate.toFixed(2), availableRooms: _count.roomByRoomType,
      })) };
    }
  }
  return AvailabilityController;
}
