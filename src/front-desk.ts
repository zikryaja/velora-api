import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Header, Headers, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs } from './availability';

type Access = {
  staff(cookie?: string): Promise<{ id: string; hotelId: string; role: string; mustChangePassword: boolean }>;
  assertOrigin(origin?: string): void;
};

export async function postedBalance(tx: Prisma.TransactionClient, hotelId: string, reservationId: string,
  currency: string, total: Prisma.Decimal) {
  const rows = await tx.payment.groupBy({
    by: ['kind'],
    where: { hotelId, reservationId, currency, status: 'POSTED', postedAt: { not: null } },
    _sum: { amount: true },
  });
  return rows.reduce((balance, row) => {
    const amount = row._sum.amount ?? new Prisma.Decimal(0);
    return row.kind === 'PAYMENT' ? balance.sub(amount) : balance.add(amount);
  }, total);
}

function transitionInput(body: unknown, arrival: boolean) {
  const confirmation = arrival ? 'guestVerified' : 'settlementConfirmed';
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException();
  const input = body as Record<string, unknown>;
  const version = input.version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 ||
      version >= 2147483647 || input[confirmation] !== true ||
      Object.keys(input).some(key => key !== 'version' && key !== confirmation)) {
    throw new BadRequestException('Reservation version and confirmation are required');
  }
  return version;
}

export function createFrontDeskController(prisma: PrismaClient, access: Access) {
  async function transition(cookie: string, origin: string, id: string, body: unknown, arrival: boolean) {
    access.assertOrigin(origin);
    const actor = await access.staff(cookie);
    if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
    const version = transitionInput(body, arrival);
    const hotelId = actor.hotelId;
    const previous = arrival ? 'CONFIRMED' : 'CHECKED_IN';
    const status = arrival ? 'CHECKED_IN' : 'CHECKED_OUT';

    try {
      return await prisma.$transaction(async tx => {
        if (!(await tx.user.findFirst({ where: {
          id: actor.id, hotelId, active: true, mustChangePassword: false, role: { in: ['ADMIN', 'RECEPTIONIST'] },
        }, select: { id: true } }))) throw new ForbiddenException();

        const reservation = await tx.reservation.findFirst({
          where: { id, hotelId },
          include: {
            hotel: { select: { name: true, timezone: true, currency: true } },
            guest: { select: { fullName: true } },
            reservationRoomByReservation: { include: { room: true } },
          },
        });
        if (!reservation) throw new NotFoundException();
        if (reservation.status !== previous || reservation.version !== version) throw new ConflictException('Reservation state changed');
        const assignments = reservation.reservationRoomByReservation.sort((a, b) => a.roomId.localeCompare(b.roomId));
        if (!assignments.length) throw new ConflictException('No assigned rooms');

        const now = new Date();
        const timezone = reservation.hotel.timezone;
        const today = dateOnly(new Intl.DateTimeFormat('sv-SE', {
          timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now));
        const policy = reservation.policySnapshot as { checkInTime?: string; currency?: string } | null;
        const currency = policy?.currency ?? reservation.hotel.currency;
        const checkInTime = policy?.checkInTime ?? '14:00';
        const time = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
        if (arrival && (today.getTime() !== reservation.checkInDate.getTime() || time < checkInTime)) {
          throw new ConflictException({
            code: 'OUTSIDE_CHECK_IN_WINDOW',
            checkInDate: reservation.checkInDate.toISOString().slice(0, 10),
            checkInTime,
            message: 'Outside the check-in window',
          });
        }

        const balance = arrival ? null : await postedBalance(tx, hotelId, id, currency, reservation.total);
        if (balance?.gt(0)) throw new ConflictException('Outstanding payment must be settled');

        const updated = await tx.reservation.updateMany({
          where: { id, hotelId, status: previous, version }, data: { status, version: { increment: 1 } },
        });
        if (!updated.count) throw new ConflictException('Reservation state changed');

        const roomIds = assignments.map(assignment => assignment.roomId);
        if (arrival) {
          if (assignments.some(assignment => assignment.checkedInAt || assignment.checkedOutAt ||
              assignment.room.retiredAt || assignment.room.physicalStatus !== 'READY')) {
            throw new ConflictException('All assigned rooms must be ready');
          }
          if (await tx.reservationRoom.findFirst({ where: {
            hotelId, roomId: { in: roomIds }, checkedInAt: { not: null }, checkedOutAt: null,
          }, select: { id: true } })) throw new ConflictException('Assigned room is occupied');
          const allocations = await tx.inventoryNight.count({ where: {
            hotelId, reservationRoomId: { in: assignments.map(assignment => assignment.id) }, stayDate: today, kind: 'BOOKED',
          } });
          if (allocations !== assignments.length) throw new ConflictException('Missing room allocation');
        } else if (assignments.some(assignment => !assignment.checkedInAt || assignment.checkedOutAt)) {
          throw new ConflictException('Stay state changed');
        }

        const occupiedUntil = new Date(Math.min(reservation.checkOutDate.getTime(),
          Math.max(today.getTime(), reservation.checkInDate.getTime() + dayMs)));
        for (const assignment of assignments) {
          const room = assignment.room;
          const updatedRoom = await tx.room.updateMany({
            where: { hotelId, id: room.id, version: room.version },
            data: { version: { increment: 1 }, ...(arrival ? {} : { physicalStatus: 'CLEANING' as const }) },
          });
          if (!updatedRoom.count) throw new ConflictException('Room changed');
          await tx.reservationRoom.update({ where: { id: assignment.id },
            data: arrival ? { checkedInAt: now } : { checkedOutAt: now } });
          if (!arrival) {
            await tx.roomStatusLog.create({ data: {
              hotelId, roomId: room.id, actorId: actor.id, oldCondition: room.physicalStatus, newCondition: 'CLEANING',
              reason: 'CHECKED_OUT', effectiveAt: now,
            } });
            await tx.inventoryNight.deleteMany({ where: {
              hotelId, reservationRoomId: assignment.id, kind: 'BOOKED', stayDate: { gte: occupiedUntil },
            } });
            await tx.reservationRoomNight.updateMany({ where: {
              hotelId, reservationRoomId: assignment.id, stayDate: { lt: occupiedUntil },
            }, data: { actualSold: true } });
          }
        }

        let invoiceId: string | undefined;
        if (!arrival) {
          const invoice = await tx.invoice.create({ data: {
            hotelId, reservationId: id, invoiceNo: 'INV-' + reservation.bookingCode, type: 'FINAL', issuedAt: now,
            snapshot: {
              hotelName: reservation.hotel.name, guestName: reservation.guest.fullName, bookingCode: reservation.bookingCode,
              checkInDate: reservation.checkInDate.toISOString().slice(0, 10),
              checkOutDate: reservation.checkOutDate.toISOString().slice(0, 10), currency, total: reservation.total.toFixed(2),
              balance: balance!.toFixed(2), paid: reservation.total.sub(balance!).toFixed(2),
              rooms: assignments.map(assignment => ({ number: assignment.room.number, rate: assignment.rateSnapshot.toFixed(2) })),
            },
          }, select: { id: true } });
          invoiceId = invoice.id;
        }
        await tx.reservationEvent.create({ data: {
          hotelId, reservationId: id, actorId: actor.id, type: status, status, occurredAt: now,
        } });
        await tx.auditLog.create({ data: {
          hotelId, actorId: actor.id, action: status, entityType: 'RESERVATION', entityId: id, result: 'SUCCESS', requestId: randomUUID(),
        } });
        return { data: { id, status, version: version + 1, invoiceId } };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Concurrent reservation or room change');
      }
      throw error;
    }
  }

  @Controller('reservations')
  class FrontDeskController {
    @Post(':id/check-in')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    checkIn(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return transition(cookie, origin, id, body, true);
    }

    @Post(':id/check-out')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    checkOut(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return transition(cookie, origin, id, body, false);
    }
  }
  return FrontDeskController;
}
