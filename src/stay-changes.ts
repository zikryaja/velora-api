import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Headers, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs, eligibleRooms } from './availability';

type Actor = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Actor>; assertOrigin(origin?: string): void };
type Mode = 'EXTEND' | 'TRANSFER';

function request(body: unknown, mode: Mode) {
  const keys = mode === 'EXTEND' ? ['version', 'reason', 'checkOutDate', 'expectedDelta'] : ['version', 'reason', 'assignmentId', 'roomId'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !keys.includes(key))) throw new BadRequestException('Invalid stay change');
  const input = body as Record<string, unknown>;
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 0 ||
      input.version >= 2147483647 || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 500) {
    throw new BadRequestException('Version and reason are required');
  }
  return { input, version: input.version, reason: input.reason.trim() };
}

export function createStayChangesController(prisma: PrismaClient, access: Access) {
  async function run(cookie: string, origin: string, id: string, body: unknown, mode: Mode) {
    access.assertOrigin(origin);
    const actor = await access.staff(cookie);
    if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
    const { input, version, reason } = request(body, mode);
    const hotelId = actor.hotelId;
    try {
      return await prisma.$transaction(async tx => {
        if (!(await tx.user.findFirst({ where: { id: actor.id, hotelId, active: true, mustChangePassword: false,
          role: { in: ['ADMIN', 'RECEPTIONIST'] } }, select: { id: true } }))) throw new ForbiddenException();
        const stay = await tx.reservation.findFirst({ where: { id, hotelId }, include: {
          hotel: { select: { timezone: true, settings: { select: { maxStayNights: true } } } },
          reservationRoomByReservation: { include: { room: { select: { physicalStatus: true, retiredAt: true } } } },
        } });
        if (!stay) throw new NotFoundException();
        if (stay.version !== version || (stay.status !== 'CONFIRMED' && !(mode === 'EXTEND' && stay.status === 'CHECKED_IN'))) {
          throw new ConflictException('Reservation cannot be changed in its current state');
        }
        const today = dateOnly(new Intl.DateTimeFormat('sv-SE', {
          timeZone: stay.hotel.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date()));
        if (!(await tx.reservation.updateMany({ where: { id, hotelId, version, status: stay.status },
          data: { version: { increment: 1 } } })).count) throw new ConflictException('Reservation changed');

        const assignments = stay.reservationRoomByReservation;
        if (!assignments.length) throw new ConflictException('No assigned rooms');
        let metadata: Prisma.InputJsonObject;
        if (mode === 'EXTEND') {
          const end = dateOnly(input.checkOutDate);
          const extraNights = (end.getTime() - stay.checkOutDate.getTime()) / dayMs;
          if (extraNights < 1 || stay.checkOutDate < today ||
              (end.getTime() - stay.checkInDate.getTime()) / dayMs > (stay.hotel.settings?.maxStayNights ?? 30)) {
            throw new BadRequestException('Extension is outside the allowed stay range');
          }
          const delta = assignments.reduce((sum, assignment) => sum.add(assignment.rateSnapshot), new Prisma.Decimal(0)).mul(extraNights);
          if (typeof input.expectedDelta !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(input.expectedDelta)) {
            throw new BadRequestException('Expected price increase is required');
          }
          if (!delta.eq(input.expectedDelta)) throw new ConflictException({ message: 'Extension price changed', delta: delta.toFixed(2) });
          const total = stay.total.add(delta);
          if (total.gte('1000000000000')) throw new BadRequestException('Booking total exceeds the supported amount');
          for (const assignment of assignments) {
            if (assignment.checkedOutAt || assignment.room.retiredAt ||
                ['MAINTENANCE', 'OUT_OF_SERVICE'].includes(assignment.room.physicalStatus)) throw new ConflictException('Assigned room unavailable');
            const nights = Array.from({ length: extraNights }, (_, index) => ({
              hotelId, reservationRoomId: assignment.id, stayDate: new Date(stay.checkOutDate.getTime() + index * dayMs),
            }));
            await tx.inventoryNight.createMany({ data: nights.map(night => ({ ...night, roomId: assignment.roomId, kind: 'BOOKED' })) });
            await tx.reservationRoomNight.createMany({ data: nights.map(night => ({ ...night, rateSnapshot: assignment.rateSnapshot })) });
          }
          await tx.reservation.update({ where: { id, hotelId }, data: { checkOutDate: end, total } });
          metadata = { checkOutDate: end.toISOString().slice(0, 10), delta: delta.toFixed(2), total: total.toFixed(2) };
        } else {
          if (typeof input.assignmentId !== 'string' || typeof input.roomId !== 'string' ||
              input.assignmentId.length > 36 || input.roomId.length > 36) throw new BadRequestException('Assignment and target room are required');
          const assignment = assignments.find(item => item.id === input.assignmentId);
          if (!assignment || assignment.checkedInAt || stay.checkInDate < today ||
              assignments.some(item => item.roomId === input.roomId)) throw new ConflictException('Assignment cannot be transferred');
          const room = await tx.room.findFirst({ where: { ...eligibleRooms(stay.checkInDate, stay.checkOutDate),
            id: input.roomId, hotelId, roomTypeId: assignment.roomTypeId }, select: { id: true } });
          if (!room) throw new ConflictException('Target room is not available in the same room type');
          const moved = await tx.inventoryNight.updateMany({
            where: { hotelId, reservationRoomId: assignment.id, kind: 'BOOKED', roomId: assignment.roomId,
              stayDate: { gte: stay.checkInDate, lt: stay.checkOutDate } },
            data: { roomId: room.id },
          });
          if (moved.count !== (stay.checkOutDate.getTime() - stay.checkInDate.getTime()) / dayMs) {
            throw new ConflictException('Assignment is missing allocated nights');
          }
          await tx.reservationRoom.update({ where: { id: assignment.id, hotelId }, data: { roomId: room.id } });
          metadata = { assignmentId: assignment.id, previousRoomId: assignment.roomId, roomId: room.id };
        }
        await tx.reservationEvent.create({ data: { hotelId, reservationId: id, actorId: actor.id,
          status: stay.status, type: mode, metadata: { ...metadata, reason } } });
        await tx.auditLog.create({ data: { hotelId, actorId: actor.id, action: mode, entityType: 'RESERVATION',
          entityId: id, result: 'SUCCESS', requestId: randomUUID() } });
        return { data: { id, version: version + 1, ...metadata } };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Room inventory changed or overlaps an allocation');
      }
      throw error;
    }
  }

  @Controller('reservations')
  class StayChangesController {
    @Post(':id/extend')
    @HttpCode(200)
    extend(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return run(cookie, origin, id, body, 'EXTEND');
    }

    @Post(':id/transfer')
    @HttpCode(200)
    transfer(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return run(cookie, origin, id, body, 'TRANSFER');
    }
  }
  return StayChangesController;
}
