import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Headers, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const select = {
  id: true, mediaId: true, position: true, altId: true, altEn: true,
  media: { select: { byteSize: true, width: true, height: true, md5Checksum: true } },
} as const;

function fields(value: unknown, create: boolean) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Invalid image fields');
  const body = value as Record<string, unknown>;
  const allowed = create ? ['mediaId', 'position', 'altId', 'altEn'] : ['position', 'altId', 'altEn'];
  if (!Object.keys(body).length || Object.keys(body).some(key => !allowed.includes(key))) throw new BadRequestException('Invalid image fields');
  const text = (key: 'altId' | 'altEn') => {
    const value = body[key];
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 240) throw new BadRequestException('Invalid image description');
    return value.trim();
  };
  const position = body.position;
  if (position !== undefined && (typeof position !== 'number' || !Number.isInteger(position) || position < 0 || position > 1000)) {
    throw new BadRequestException('Invalid image position');
  }
  const mediaId = body.mediaId;
  if (create && (typeof mediaId !== 'string' || !uuid.test(mediaId))) throw new BadRequestException('Invalid media id');
  if (create && (body.altId === undefined || body.altEn === undefined)) throw new BadRequestException('Both image descriptions are required');
  return {
    ...(create ? { mediaId: mediaId as string } : {}),
    ...(position !== undefined ? { position } : {}),
    ...(body.altId !== undefined ? { altId: text('altId') } : {}),
    ...(body.altEn !== undefined ? { altEn: text('altEn') } : {}),
  };
}

export function createRoomImageController(prisma: PrismaClient, access: Access) {
  async function actor(cookie: string | undefined, origin?: string) {
    const user = await access.staff(cookie);
    if (user.mustChangePassword) throw new ForbiddenException();
    if (origin !== undefined) access.assertOrigin(origin);
    return user;
  }

  async function audit(tx: Prisma.TransactionClient, user: Staff, action: string, entityId: string) {
    await tx.auditLog.create({ data: {
      hotelId: user.hotelId, actorId: user.id, action, entityType: 'ROOM_IMAGE', entityId,
      result: 'SUCCESS', requestId: randomUUID(),
    } });
  }

  @Controller('room-types/:roomTypeId/images')
  class RoomImagesController {
    @Get()
    async list(@Headers('cookie') cookie: string, @Param('roomTypeId') roomTypeId: string) {
      const user = await actor(cookie);
      if (!uuid.test(roomTypeId)) throw new NotFoundException();
      if (!(await prisma.roomType.findFirst({ where: { id: roomTypeId, hotelId: user.hotelId }, select: { id: true } }))) {
        throw new NotFoundException();
      }
      const data = await prisma.roomImage.findMany({
        where: { hotelId: user.hotelId, roomTypeId, roomId: null }, select,
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      return { data: data.map(image => ({ ...image, url: `/api/v1/public/media/${image.mediaId}` })) };
    }

    @Post()
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string,
      @Param('roomTypeId') roomTypeId: string, @Body() body: unknown) {
      const user = await actor(cookie, origin);
      if (user.role !== 'ADMIN') throw new ForbiddenException();
      if (!uuid.test(roomTypeId)) throw new NotFoundException();
      const data = fields(body, true);
      const mediaId = data.mediaId!;
      try {
        return await prisma.$transaction(async tx => {
          const roomType = await tx.roomType.findFirst({ where: { id: roomTypeId, hotelId: user.hotelId, active: true }, select: { id: true } });
          if (!roomType) throw new NotFoundException();
          const media = await tx.mediaAsset.findFirst({ where: { id: mediaId, hotelId: user.hotelId }, select: { id: true } });
          if (!media) throw new NotFoundException('Media unavailable');
          const [count, duplicate] = await Promise.all([
            tx.roomImage.count({ where: { hotelId: user.hotelId, roomTypeId, roomId: null } }),
            tx.roomImage.findFirst({ where: { hotelId: user.hotelId, roomTypeId, roomId: null, mediaId }, select: { id: true } }),
          ]);
          if (count >= 12) throw new ConflictException('A room type can contain at most 12 images');
          if (duplicate) throw new ConflictException('Media is already attached to this room type');
          const position = data.position ?? count;
          const image = await tx.roomImage.create({ data: {
            hotelId: user.hotelId, roomTypeId, mediaId, position,
            altId: data.altId!, altEn: data.altEn!,
          }, select });
          await audit(tx, user, 'ADD_ROOM_IMAGE', image.id);
          return { data: { ...image, url: `/api/v1/public/media/${image.mediaId}` } };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw new ConflictException('Room gallery changed; reload and retry');
        throw error;
      }
    }

    @Patch(':imageId')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string,
      @Param('roomTypeId') roomTypeId: string, @Param('imageId') imageId: string, @Body() body: unknown) {
      const user = await actor(cookie, origin);
      if (user.role !== 'ADMIN') throw new ForbiddenException();
      if (!uuid.test(roomTypeId) || !uuid.test(imageId)) throw new NotFoundException();
      const data = fields(body, false);
      if (!Object.keys(data).length) throw new BadRequestException('No image changes supplied');
      return prisma.$transaction(async tx => {
        const where = { id: imageId, hotelId: user.hotelId, roomTypeId, roomId: null };
        if (!(await tx.roomImage.updateMany({ where, data })).count) throw new NotFoundException();
        const image = await tx.roomImage.findFirstOrThrow({ where, select });
        await audit(tx, user, 'UPDATE_ROOM_IMAGE', imageId);
        return { data: { ...image, url: `/api/v1/public/media/${image.mediaId}` } };
      });
    }

    @Delete(':imageId')
    async remove(@Headers('cookie') cookie: string, @Headers('origin') origin: string,
      @Param('roomTypeId') roomTypeId: string, @Param('imageId') imageId: string) {
      const user = await actor(cookie, origin);
      if (user.role !== 'ADMIN') throw new ForbiddenException();
      if (!uuid.test(roomTypeId) || !uuid.test(imageId)) throw new NotFoundException();
      return prisma.$transaction(async tx => {
        const where = { id: imageId, hotelId: user.hotelId, roomTypeId, roomId: null };
        if (!(await tx.roomImage.deleteMany({ where })).count) throw new NotFoundException();
        await audit(tx, user, 'REMOVE_ROOM_IMAGE', imageId);
        return { data: { id: imageId } };
      });
    }
  }
  return RoomImagesController;
}
