import { BadRequestException, Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';

const catalogFields = {
  slug: true, nameId: true, nameEn: true, descriptionId: true, descriptionEn: true,
  capacity: true, sizeM2: true, baseRate: true,
  roomImageByRoomType: {
    where: { roomId: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: { mediaId: true, altId: true, altEn: true },
  },
} satisfies Prisma.RoomTypeSelect;
const published: Prisma.RoomTypeWhereInput = { published: true, active: true, hotel: { active: true } };

function roomDto(room: Prisma.RoomTypeGetPayload<{ select: typeof catalogFields }>) {
  const { roomImageByRoomType, ...fields } = room;
  return { ...fields, baseRate: room.baseRate.toFixed(2), images: roomImageByRoomType.map(image => ({
    url: `/api/v1/public/media/${image.mediaId}?v=railway-media-1`, altId: image.altId, altEn: image.altEn,
  })) };
}

export function positiveInteger(value: string | undefined, fallback: number, max: number) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new BadRequestException('Invalid pagination');
  }
  return number;
}

export function createCatalogController(prisma: PrismaClient) {
  @Controller('public/room-types')
  class CatalogController {
    @Get()
    async list(@Query('page') pageParam?: string, @Query('limit') limitParam?: string) {
      const page = positiveInteger(pageParam, 1, 10_000);
      const limit = positiveInteger(limitParam, 12, 100);
      const [rooms, total] = await prisma.$transaction([
        prisma.roomType.findMany({
          where: published, select: catalogFields, orderBy: [{ baseRate: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * limit, take: limit,
        }),
        prisma.roomType.count({ where: published }),
      ]);
      return { data: rooms.map(roomDto), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Get(':slug')
    async detail(@Param('slug') slug: string) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 100) throw new NotFoundException();
      const room = await prisma.roomType.findFirst({ where: { ...published, slug }, select: catalogFields });
      if (!room) throw new NotFoundException();
      return { data: roomDto(room) };
    }
  }
  return CatalogController;
}
