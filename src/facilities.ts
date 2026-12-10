import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, Headers, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };

export const publicFacilityFields = {
  id: true, nameId: true, nameEn: true, descriptionId: true, descriptionEn: true, position: true, mediaId: true,
} as const;
const staffFields = { ...publicFacilityFields, active: true, published: true } as const;
const textFields = { nameId: 120, nameEn: 120, descriptionId: 4000, descriptionEn: 4000 } as const;

function fields(body: unknown, create: boolean) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length ||
      Object.keys(body).some(key => !Object.hasOwn(textFields, key) && !['position', 'published', 'mediaId'].includes(key))) {
    throw new BadRequestException('Invalid facility fields');
  }
  const input = body as Record<string, unknown>;
  const data: { nameId?: string; nameEn?: string; descriptionId?: string; descriptionEn?: string; position?: number; published?: boolean; mediaId?: string | null } = {};
  for (const key of Object.keys(textFields) as (keyof typeof textFields)[]) {
    if (!create && !Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (typeof value !== 'string' || !value.trim() || value.length > textFields[key]) throw new BadRequestException('Invalid facility text');
    data[key] = value.trim();
  }
  if (Object.hasOwn(input, 'position')) {
    const value = input.position;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10000) {
      throw new BadRequestException('Invalid facility position');
    }
    data.position = value;
  }
  if (Object.hasOwn(input, 'published')) {
    if (typeof input.published !== 'boolean') throw new BadRequestException('Invalid publication flag');
    data.published = input.published;
  }
  if (Object.hasOwn(input, 'mediaId')) {
    if (input.mediaId !== null && (typeof input.mediaId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.mediaId))) {
      throw new BadRequestException('Invalid media id');
    }
    data.mediaId = input.mediaId as string | null;
  }
  return data;
}

export function createFacilitiesController(prisma: PrismaClient, access: Access) {
  async function admin(cookie: string) {
    const actor = await access.staff(cookie);
    if (actor.role !== 'ADMIN' || actor.mustChangePassword) throw new ForbiddenException();
    return actor;
  }

  async function mutation<T extends { id: string }>(actor: Staff, action: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await prisma.$transaction(async tx => {
        if (!(await tx.user.findFirst({ where: {
          id: actor.id, hotelId: actor.hotelId, active: true, role: 'ADMIN', mustChangePassword: false,
        }, select: { id: true } }))) throw new ForbiddenException();
        const data = await work(tx);
        await tx.auditLog.create({ data: {
          hotelId: actor.hotelId, actorId: actor.id, action, entityType: 'FACILITY', entityId: data.id,
          result: 'SUCCESS', requestId: randomUUID(),
        } });
        return { data };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('Concurrent facility change');
      }
      throw error;
    }
  }

  @Controller('facilities')
  class FacilitiesController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string, @Query('limit') rawLimit?: string) {
      const { hotelId } = await admin(cookie);
      const page = positiveInteger(rawPage, 1, 10000);
      const limit = positiveInteger(rawLimit, 25, 100);
      const where = { hotelId, active: true };
      const [data, total] = await prisma.$transaction([
        prisma.facility.findMany({ where, select: staffFields, orderBy: [{ position: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * limit, take: limit }),
        prisma.facility.count({ where }),
      ]);
      return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Post()
    @Header('Cache-Control', 'no-store')
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await admin(cookie);
      const data = fields(body, true);
      return mutation(actor, 'CREATE_FACILITY', async tx => {
        if (data.mediaId) {
          const media = await tx.mediaAsset.findFirst({ where: { id: data.mediaId, hotelId: actor.hotelId }, select: { id: true } });
          if (!media) throw new NotFoundException('Media unavailable');
        }
        return tx.facility.create({
          data: { hotelId: actor.hotelId, nameId: data.nameId!, nameEn: data.nameEn!,
            descriptionId: data.descriptionId!, descriptionEn: data.descriptionEn!,
            position: data.position ?? 0, published: data.published, mediaId: data.mediaId },
          select: staffFields,
        });
      });
    }

    @Patch(':id')
    @Header('Cache-Control', 'no-store')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await admin(cookie);
      const data = fields(body, false);
      return mutation(actor, 'UPDATE_FACILITY', async tx => {
        if (data.mediaId) {
          const media = await tx.mediaAsset.findFirst({ where: { id: data.mediaId, hotelId: actor.hotelId }, select: { id: true } });
          if (!media) throw new NotFoundException('Media unavailable');
        }
        const where = { id, hotelId: actor.hotelId, active: true };
        if (!(await tx.facility.updateMany({ where, data })).count) throw new NotFoundException();
        return tx.facility.findUniqueOrThrow({ where, select: staffFields });
      });
    }

    @Delete(':id')
    @Header('Cache-Control', 'no-store')
    async deactivate(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      access.assertOrigin(origin);
      const actor = await admin(cookie);
      return mutation(actor, 'DEACTIVATE_FACILITY', async tx => {
        const where = { id, hotelId: actor.hotelId, active: true };
        if (!(await tx.facility.updateMany({ where, data: { active: false, published: false } })).count) throw new NotFoundException();
        return { id };
      });
    }
  }
  return FacilitiesController;
}
