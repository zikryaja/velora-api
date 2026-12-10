import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Patch } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';

type Access = {
  staff(cookie?: string): Promise<{ id: string; hotelId: string; role: string; mustChangePassword: boolean }>;
  assertOrigin(origin?: string): void;
};
const timing = { checkInTime: true, checkOutTime: true, holdMinutes: true, maxStayNights: true, cancelCutoffHours: true } as const;
const settings = { ...timing, minDepositPercent: true, policyVersion: true, onlinePaymentEnabled: true } as const;
const limits = { holdMinutes: [1, 10080], maxStayNights: [1, 365], cancelCutoffHours: [0, 720], minDepositPercent: [1, 100] } as const;

function policy(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid policy');
  const { policyVersion, ...changes } = body as Record<string, unknown>;
  if (typeof policyVersion !== 'number' || !Number.isInteger(policyVersion) ||
      policyVersion < 1 || policyVersion >= 2147483647 || !Object.keys(changes).length) {
    throw new BadRequestException('Policy version and changes are required');
  }
  const data: Prisma.HotelSettingsUpdateManyMutationInput = {};
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'checkInTime' || key === 'checkOutTime') {
      if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new BadRequestException('Invalid time');
      data[key] = value;
    } else if (Object.hasOwn(limits, key)) {
      const field = key as keyof typeof limits;
      const [min, max] = limits[field];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        throw new BadRequestException('Policy value is outside the allowed range');
      }
      data[field] = value;
    } else {
      throw new BadRequestException('Unsupported policy field');
    }
  }
  return { policyVersion, data };
}

export function createHotelSettingsController(prisma: PrismaClient, access: Access) {
  @Controller('hotel/settings')
  class HotelSettingsController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async read(@Headers('cookie') cookie: string) {
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      const where = { hotelId: actor.hotelId };
      const data = actor.role === 'ADMIN'
        ? await prisma.hotelSettings.findUnique({ where, select: settings })
        : await prisma.hotelSettings.findUnique({ where, select: timing });
      if (!data) throw new NotFoundException();
      return { data };
    }

    @Patch()
    @Header('Cache-Control', 'no-store')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await access.staff(cookie);
      if (actor.role !== 'ADMIN' || actor.mustChangePassword) throw new ForbiddenException();
      const { policyVersion, data } = policy(body);
      const hotelId = actor.hotelId;
      try {
        return await prisma.$transaction(async tx => {
          if (!(await tx.user.findFirst({ where: {
            id: actor.id, hotelId, active: true, role: 'ADMIN', mustChangePassword: false,
          }, select: { id: true } }))) throw new ForbiddenException();
          const where = { hotelId };
          const before = await tx.hotelSettings.findUnique({ where, select: settings });
          if (!before) throw new NotFoundException();
          const changed = await tx.hotelSettings.updateMany({
            where: { ...where, policyVersion }, data: { ...data, policyVersion: { increment: 1 } },
          });
          if (!changed.count) throw new ConflictException('Policy changed. Reload and retry.');
          const after = await tx.hotelSettings.findUniqueOrThrow({ where, select: settings });
          await tx.auditLog.create({ data: {
            hotelId, actorId: actor.id, action: 'UPDATE_POLICY', entityType: 'HOTEL_SETTINGS', entityId: hotelId,
            result: 'SUCCESS', metadata: { before, after }, requestId: randomUUID(),
          } });
          return { data: after };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
          throw new ConflictException('Concurrent policy change');
        }
        throw error;
      }
    }
  }
  return HotelSettingsController;
}
