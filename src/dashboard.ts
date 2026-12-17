import { BadRequestException, Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Query } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs } from './availability';

type Staff = { hotelId: string; role: string; mustChangePassword: boolean };

export function midnight(date: Date, timezone: string) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  let instant = date.getTime();
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
    const local = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
    if (local === date.getTime()) return new Date(instant);
    instant += date.getTime() - local;
  }
  throw new BadRequestException('Cannot resolve the hotel day boundary');
}

export function createDashboardController(prisma: PrismaClient, staff: (cookie?: string) => Promise<Staff>) {
  @Controller('dashboard')
  class DashboardController {
    @Get('summary')
    @Header('Cache-Control', 'no-store')
    async summary(@Headers('cookie') cookie: string, @Query('date') rawDate?: string, @Query('month') month?: string) {
      const actor = await staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      if (month !== undefined && (rawDate !== undefined || typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
        throw new BadRequestException('Provide a date or a valid month');
      }
      const hotelId = actor.hotelId;
      return prisma.$transaction(async tx => {
        const hotel = await tx.hotel.findFirst({
          where: { id: hotelId, active: true }, select: { timezone: true, currency: true },
        });
        if (!hotel) throw new NotFoundException();
        const { timezone, currency } = hotel;
        const today = new Intl.DateTimeFormat('sv-SE', {
          timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());
        const date = dateOnly(month ? month + '-01' : rawDate ?? today);
        const end = new Date(date);
        if (month) end.setUTCMonth(end.getUTCMonth() + 1);
        else end.setUTCDate(end.getUTCDate() + 1);
        const days = { gte: date, lt: end };
        const utcWindow = { gte: midnight(date, timezone), lt: midnight(end, timezone) };

        const bookings = await tx.reservation.aggregate({
          where: { hotelId, createdAt: utcWindow }, _count: { _all: true }, _sum: { guestCount: true },
        });
        const rooms = await tx.room.findMany({ where: {
          hotelId, activeFrom: { lt: end }, OR: [{ retiredAt: null }, { retiredAt: { gt: date } }],
        }, select: { id: true, activeFrom: true, retiredAt: true } });
        const blocks = await tx.roomBlock.findMany({
          where: {
            hotelId, startDate: { lt: end }, endDate: { gt: date },
          },
          select: { roomId: true, startDate: true, endDate: true, cancelledAt: true },
        });
        const soldRoomNights = await tx.reservationRoomNight.count({ where: { hotelId, stayDate: days, actualSold: true } });
        const scheduledArrivalsCount = await tx.reservation.count({
          where: { hotelId, checkInDate: days, status: { in: ['CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT'] } },
        });
        const scheduledDeparturesCount = await tx.reservation.count({
          where: { hotelId, checkOutDate: days, status: { in: ['CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT'] } },
        });
        const stayEvents = await tx.reservationEvent.groupBy({
          by: ['type'], where: { hotelId, occurredAt: utcWindow, type: { in: ['CHECKED_IN', 'CHECKED_OUT'] } }, _count: { _all: true },
        });
        const [arrivalBookings, departureBookings, recentActivity] = await Promise.all([
          tx.reservation.findMany({ where: {
            hotelId, checkInDate: days, status: { in: ['CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT'] },
          }, select: { bookingCode: true, status: true, checkInDate: true, checkOutDate: true, guestCount: true },
          orderBy: [{ checkInDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: 8 }),
          tx.reservation.findMany({ where: {
            hotelId, checkOutDate: days, status: { in: ['CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT'] },
          }, select: { bookingCode: true, status: true, checkInDate: true, checkOutDate: true, guestCount: true },
          orderBy: [{ checkOutDate: 'asc' }, { id: 'asc' }], take: 8 }),
          tx.reservationEvent.findMany({ where: { hotelId, occurredAt: utcWindow },
            select: { type: true, occurredAt: true, reservation: { select: { bookingCode: true } } },
            orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 6 }),
        ]);
        const payments = await tx.payment.groupBy({
          by: ['kind'], where: { hotelId, postedAt: utcWindow, currency, status: 'POSTED' }, _sum: { amount: true },
        });
        const receipts = payments.reduce((sum, row) => {
          const amount = row._sum.amount ?? new Prisma.Decimal(0);
          return row.kind === 'PAYMENT' ? sum.add(amount) : sum.sub(amount);
        }, new Prisma.Decimal(0));

        let activeRooms = 0;
        let sellableRoomNights = 0;
        for (let day = date; day < end; day = new Date(day.getTime() + dayMs)) {
          const dayEnd = midnight(new Date(day.getTime() + dayMs), timezone);
          const active = rooms.filter(room => room.activeFrom <= day && (!room.retiredAt || room.retiredAt > day));
          activeRooms = active.length;
          const blocked = new Set(blocks.filter(block => block.startDate <= day && block.endDate > day &&
            (!block.cancelledAt || block.cancelledAt >= dayEnd)).map(block => block.roomId));
          sellableRoomNights += active.filter(room => !blocked.has(room.id)).length;
        }
        return { data: {
          date: date.toISOString().slice(0, 10), endDate: new Date(end.getTime() - dayMs).toISOString().slice(0, 10),
          timezone, currency,
          bookingsCreated: bookings._count._all, guestsOnNewBookings: bookings._sum.guestCount ?? 0,
          activeRooms, soldRoomNights, sellableRoomNights,
          occupancyPercent: sellableRoomNights ? Math.round(10000 * soldRoomNights / sellableRoomNights) / 100 : null,
          scheduledArrivals: scheduledArrivalsCount, scheduledDepartures: scheduledDeparturesCount,
          actualCheckIns: stayEvents.find(row => row.type === 'CHECKED_IN')?._count._all ?? 0,
          actualCheckOuts: stayEvents.find(row => row.type === 'CHECKED_OUT')?._count._all ?? 0,
          arrivalBookings: arrivalBookings.map(row => ({ ...row,
            checkInDate: row.checkInDate.toISOString().slice(0, 10), checkOutDate: row.checkOutDate.toISOString().slice(0, 10) })),
          departureBookings: departureBookings.map(row => ({ ...row,
            checkInDate: row.checkInDate.toISOString().slice(0, 10), checkOutDate: row.checkOutDate.toISOString().slice(0, 10) })),
          recentActivity: recentActivity.map(row => ({ type: row.type, occurredAt: row.occurredAt, bookingCode: row.reservation.bookingCode })),
          netPostedReceipts: receipts.toFixed(2),
        } };
      });
    }
  }

  return DashboardController;
}
