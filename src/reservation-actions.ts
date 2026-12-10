import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs } from './availability';
import { midnight } from './dashboard';
import { postedBalance } from './front-desk';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };

function closure(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid booking action');
  const { version, reason, ...extras } = body as Record<string, unknown>;
  if (Object.keys(extras).length || typeof version !== 'number' || !Number.isInteger(version) ||
      version < 0 || version >= 2147483647 || typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
    throw new BadRequestException('Reservation version and reason are required');
  }
  return { version, reason: reason.trim() };
}

export function createReservationActionsController(prisma: PrismaClient, access: Access) {
  async function close(cookie: string, origin: string, id: string, body: unknown, status: 'CANCELLED' | 'NO_SHOW') {
    access.assertOrigin(origin);
    const actor = await access.staff(cookie);
    if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
    const { version, reason } = closure(body);
    const hotelId = actor.hotelId;
    try {
      return await prisma.$transaction(async tx => {
        if (!(await tx.user.findFirst({ where: {
          id: actor.id, hotelId, active: true, mustChangePassword: false, role: { in: ['ADMIN', 'RECEPTIONIST'] },
        }, select: { id: true } }))) throw new ForbiddenException();
        const reservation = await tx.reservation.findFirst({
          where: { id, hotelId }, include: {
            hotel: { select: { timezone: true, currency: true } },
            reservationRoomByReservation: { select: { id: true, checkedInAt: true } },
          },
        });
        if (!reservation) throw new NotFoundException();
        if (reservation.version !== version || (reservation.status !== 'CONFIRMED' &&
            !(status === 'CANCELLED' && reservation.status === 'PENDING_PAYMENT')) ||
            reservation.reservationRoomByReservation.some(room => room.checkedInAt)) {
          throw new ConflictException('Reservation cannot be closed in its current state');
        }
        const now = new Date();
        const timezone = reservation.hotel.timezone;
        const nextDay = new Date(reservation.checkInDate.getTime() + dayMs);
        if (status === 'NO_SHOW' && now < midnight(nextDay, timezone)) {
          throw new ConflictException('No-show can be recorded after the scheduled arrival date');
        }
        const today = dateOnly(new Intl.DateTimeFormat('sv-SE', {
          timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now));
        const policy = reservation.policySnapshot as { currency?: string; cancelCutoffHours?: number; checkInTime?: string } | null;
        const currency = policy?.currency ?? reservation.hotel.currency;
        const [hours, minutes] = (policy?.checkInTime ?? '14:00').split(':').map(Number);
        const arrival = midnight(reservation.checkInDate, timezone).getTime() + (hours * 60 + minutes) * 60_000;
        const lateCancellation = status === 'CANCELLED' && now.getTime() > arrival - (policy?.cancelCutoffHours ?? 24) * 3_600_000;
        const updated = await tx.reservation.updateMany({ where: { id, hotelId, version, status: reservation.status },
          data: { status, version: { increment: 1 }, holdExpiresAt: null } });
        if (!updated.count) throw new ConflictException('Reservation state changed');
        const balance = await postedBalance(tx, hotelId, id, currency, reservation.total);
        const refundReview = balance.lt(reservation.total);
        await tx.inventoryNight.deleteMany({ where: {
          hotelId, reservationRoomId: { in: reservation.reservationRoomByReservation.map(room => room.id) },
          stayDate: { gte: today }, kind: { in: ['HOLD', 'BOOKED'] },
        } });
        await tx.reservationEvent.create({ data: { hotelId, reservationId: id, actorId: actor.id,
          status, type: status, occurredAt: now, metadata: { reason, lateCancellation, refundReview } } });
        await tx.auditLog.create({ data: { hotelId, actorId: actor.id, action: status,
          entityType: 'RESERVATION', entityId: id, result: 'SUCCESS', requestId: randomUUID(),
          metadata: { lateCancellation, refundReview } } });
        return { data: { id, status, version: version + 1, lateCancellation, refundReview } };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new ConflictException('Concurrent reservation change');
      }
      throw error;
    }
  }

  @Controller('reservations')
  class ReservationActionsController {
    @Get(':id')
    @Header('Cache-Control', 'no-store')
    async detail(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      const hotelId = actor.hotelId;
      return prisma.$transaction(async tx => {
        const booking = await tx.reservation.findFirst({
          where: { id, hotelId }, select: {
            id: true, bookingCode: true, status: true, source: true, version: true, total: true, guestCount: true,
            checkInDate: true, checkOutDate: true, policySnapshot: true, hotel: { select: { currency: true } },
            guest: actor.role === 'MANAGER' ? false : { select: { fullName: true, email: true, phone: true } },
            reservationRoomByReservation: actor.role === 'MANAGER' ? false : {
              select: {
                id: true, roomId: true, roomTypeId: true, guestCount: true, rateSnapshot: true,
                room: { select: { number: true, physicalStatus: true } },
              },
              orderBy: { id: 'asc' },
            },
            invoiceByReservation: { where: { type: 'FINAL' }, select: { id: true }, orderBy: { version: 'desc' }, take: 1 },
          },
        });
        if (!booking) throw new NotFoundException();
        const { hotel, policySnapshot, invoiceByReservation, total, checkInDate, checkOutDate,
          reservationRoomByReservation, ...fields } = booking;
        const currency = (policySnapshot as { currency?: string } | null)?.currency ?? hotel.currency;
        const balance = await postedBalance(tx, hotelId, id, currency, total);
        return { data: { ...fields, checkInDate: checkInDate.toISOString().slice(0, 10), checkOutDate: checkOutDate.toISOString().slice(0, 10),
          total: total.toFixed(2), balance: balance.toFixed(2), currency, invoiceId: invoiceByReservation[0]?.id ?? null,
          assignments: reservationRoomByReservation?.map(row => ({ ...row, rateSnapshot: row.rateSnapshot.toFixed(2) })) } };
      }, { isolationLevel: 'RepeatableRead' });
    }

    @Patch(':id')
    @Header('Cache-Control', 'no-store')
    async update(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException();
      const { version, guestCount, ...extras } = body as Record<string, unknown>;
      if (Object.keys(extras).length || typeof version !== 'number' || !Number.isInteger(version) || version < 0 ||
          typeof guestCount !== 'number' || !Number.isInteger(guestCount) || guestCount < 1 || guestCount > 600) throw new BadRequestException();
      const hotelId = actor.hotelId;
      try {
        return await prisma.$transaction(async tx => {
          if (!(await tx.user.findFirst({ where: { id: actor.id, hotelId, active: true,
            role: { in: ['ADMIN', 'RECEPTIONIST'] }, mustChangePassword: false }, select: { id: true } }))) throw new ForbiddenException();
          const row = await tx.reservation.findFirst({
            where: { id, hotelId }, select: { version: true, status: true, reservationRoomByReservation: {
              orderBy: { id: 'asc' }, select: { id: true, roomType: { select: { capacity: true } } },
            } },
          });
          if (!row) throw new NotFoundException();
          if (row.status !== 'CONFIRMED' || row.version !== version) throw new ConflictException('Reservation changed');
          const rooms = row.reservationRoomByReservation;
          if (!rooms.length || guestCount < rooms.length || rooms.reduce((total, room) => total + room.roomType.capacity, 0) < guestCount) {
            throw new BadRequestException('Guest count exceeds room assignments');
          }
          if (!(await tx.reservation.updateMany({ where: { id, hotelId, version, status: 'CONFIRMED' },
            data: { guestCount, version: { increment: 1 } } })).count) throw new ConflictException('Reservation changed');
          let remaining = guestCount;
          for (const [index, room] of rooms.entries()) {
            const assigned = Math.min(room.roomType.capacity, remaining - (rooms.length - index - 1));
            await tx.reservationRoom.update({ where: { id: room.id, hotelId }, data: { guestCount: assigned } });
            remaining -= assigned;
          }
          await tx.auditLog.create({ data: { hotelId, actorId: actor.id, action: 'UPDATE_GUEST_COUNT',
            entityType: 'RESERVATION', entityId: id, result: 'SUCCESS', requestId: randomUUID() } });
          return { data: { id, guestCount, version: version + 1 } };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw new ConflictException();
        throw error;
      }
    }

    @Post(':id/cancel')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    cancel(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return close(cookie, origin, id, body, 'CANCELLED');
    }

    @Post(':id/no-show')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    noShow(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return close(cookie, origin, id, body, 'NO_SHOW');
    }
  }
  return ReservationActionsController;
}
