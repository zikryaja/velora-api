import { BadRequestException, Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Query, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import ExcelJS = require('exceljs');
import PDFDocument = require('pdfkit');
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs } from './availability';
import { midnight } from './dashboard';

type Staff = { hotelId: string; role: string; mustChangePassword: boolean };
type DateRange = { start?: string; end?: string };
type ReportKind = 'daily' | 'revenue' | 'occupancy' | 'bookings';
type Row = {
  date: string; bookingsCreated: number; guestsBooked: number; cancellations: number; noShows: number;
  checkIns: number; checkOuts: number; sellableNights: number; soldNights: number;
  occupancy: number | null; earned: string; receipts: string;
};

const columns = {
  daily: ['date', 'bookingsCreated', 'guestsBooked', 'checkIns', 'checkOuts', 'soldNights', 'occupancy', 'receipts'],
  revenue: ['date', 'earned', 'receipts'],
  occupancy: ['date', 'sellableNights', 'soldNights', 'occupancy'],
  bookings: ['date', 'bookingsCreated', 'guestsBooked', 'cancellations', 'noShows'],
} as const satisfies Record<ReportKind, readonly (keyof Row)[]>;

const headers: Record<keyof Row, [string, string]> = {
  date: ['Tanggal', 'Date'], bookingsCreated: ['Booking baru', 'New bookings'], guestsBooked: ['Tamu', 'Guests'],
  cancellations: ['Batal', 'Cancelled'], noShows: ['Tidak datang', 'No-shows'], checkIns: ['Check-in', 'Check-ins'],
  checkOuts: ['Check-out', 'Check-outs'], sellableNights: ['Malam tersedia', 'Sellable nights'],
  soldNights: ['Malam terjual', 'Sold nights'], occupancy: ['Okupansi (%)', 'Occupancy (%)'],
  earned: ['Pendapatan kamar', 'Room revenue'], receipts: ['Kas bersih', 'Net receipts'],
};

function project(kind: ReportKind, row: Row) {
  return Object.fromEntries(columns[kind].map(key => [key, row[key]]));
}

function totals(rows: Row[]): Row {
  const sum = (key: 'bookingsCreated' | 'guestsBooked' | 'cancellations' | 'noShows' | 'checkIns' | 'checkOuts' | 'sellableNights' | 'soldNights') =>
    rows.reduce((total, row) => total + row[key], 0);
  const money = (key: 'earned' | 'receipts') =>
    rows.reduce((total, row) => total.add(row[key]), new Prisma.Decimal(0)).toFixed(2);
  const sellableNights = sum('sellableNights');
  const soldNights = sum('soldNights');
  return {
    date: '', bookingsCreated: sum('bookingsCreated'), guestsBooked: sum('guestsBooked'),
    cancellations: sum('cancellations'), noShows: sum('noShows'), checkIns: sum('checkIns'),
    checkOuts: sum('checkOuts'), sellableNights, soldNights,
    occupancy: sellableNights ? Math.round(10000 * soldNights / sellableNights) / 100 : null,
    earned: money('earned'), receipts: money('receipts'),
  };
}

export function createReportsController(prisma: PrismaClient, staff: (cookie?: string) => Promise<Staff>) {
  async function report(cookie: string, range: DateRange) {
    const actor = await staff(cookie);
    if (actor.mustChangePassword || !['ADMIN', 'MANAGER'].includes(actor.role)) throw new ForbiddenException();
    const hotelId = actor.hotelId;
    return prisma.$transaction(async tx => {
      const hotel = await tx.hotel.findFirst({ where: { id: hotelId, active: true },
        select: { timezone: true, currency: true } });
      if (!hotel) throw new NotFoundException();
      const { timezone, currency } = hotel;
      const formatter = new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      });
      if ((range.start === undefined) !== (range.end === undefined)) throw new BadRequestException('Provide both dates');
      const today = formatter.format(new Date());
      const start = dateOnly(range.start ?? today);
      const end = dateOnly(range.end ?? today);
      const dayCount = (end.getTime() - start.getTime()) / dayMs + 1;
      if (dayCount < 1 || dayCount > 366) throw new BadRequestException('Select an inclusive range of 1–366 days');
      const utcRange = { gte: midnight(start, timezone), lt: midnight(new Date(end.getTime() + dayMs), timezone) };
      const days = { gte: start, lte: end };
      const [bookings, events, payments, sold, rooms, blocks] = await Promise.all([
        tx.reservation.findMany({ where: { hotelId, createdAt: utcRange }, select: { createdAt: true, guestCount: true } }),
        tx.reservationEvent.findMany({ where: {
          hotelId, occurredAt: utcRange, type: { in: ['CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'NO_SHOW'] },
        }, select: { type: true, occurredAt: true } }),
        tx.payment.findMany({ where: { hotelId, postedAt: utcRange, currency, status: 'POSTED' },
          select: { postedAt: true, kind: true, amount: true } }),
        tx.reservationRoomNight.groupBy({ by: ['stayDate'], where: { hotelId, stayDate: days, actualSold: true },
          _count: { _all: true }, _sum: { rateSnapshot: true, discountSnapshot: true } }),
        tx.room.findMany({ where: {
          hotelId, activeFrom: { lte: end }, OR: [{ retiredAt: null }, { retiredAt: { gt: start } }],
        }, select: { id: true, activeFrom: true, retiredAt: true } }),
        tx.roomBlock.findMany({ where: {
          hotelId, startDate: { lte: end }, endDate: { gt: start },
          OR: [{ cancelledAt: null }, { cancelledAt: { gte: utcRange.gte } }],
        }, select: { roomId: true, startDate: true, endDate: true, cancelledAt: true } }),
      ]);

      const rows = new Map<string, Row>();
      const cash = new Map<string, Prisma.Decimal>();
      for (let offset = 0; offset < dayCount; offset++) {
        const date = new Date(start.getTime() + offset * dayMs);
        const key = date.toISOString().slice(0, 10);
        const active = new Set(rooms.filter(room => room.activeFrom <= date && (!room.retiredAt || room.retiredAt > date)).map(room => room.id));
        const blocked = new Set(blocks.filter(block => active.has(block.roomId) && block.startDate <= date && block.endDate > date &&
          (!block.cancelledAt || formatter.format(block.cancelledAt) > key)).map(block => block.roomId));
        rows.set(key, { date: key, bookingsCreated: 0, guestsBooked: 0, cancellations: 0, noShows: 0,
          checkIns: 0, checkOuts: 0, sellableNights: active.size - blocked.size, soldNights: 0,
          occupancy: null, earned: '0.00', receipts: '0.00' });
      }
      for (const booking of bookings) {
        const row = rows.get(formatter.format(booking.createdAt))!;
        row.bookingsCreated++;
        row.guestsBooked += booking.guestCount;
      }
      for (const event of events) {
        const row = rows.get(formatter.format(event.occurredAt))!;
        if (event.type === 'CHECKED_IN') row.checkIns++;
        if (event.type === 'CHECKED_OUT') row.checkOuts++;
        if (event.type === 'CANCELLED') row.cancellations++;
        if (event.type === 'NO_SHOW') row.noShows++;
      }
      for (const payment of payments) {
        if (!payment.postedAt) continue;
        const key = formatter.format(payment.postedAt);
        const previous = cash.get(key) ?? new Prisma.Decimal(0);
        cash.set(key, payment.kind === 'PAYMENT' ? previous.add(payment.amount) : previous.sub(payment.amount));
      }
      for (const night of sold) {
        const row = rows.get(night.stayDate.toISOString().slice(0, 10))!;
        row.soldNights = night._count._all;
        row.earned = (night._sum.rateSnapshot ?? new Prisma.Decimal(0)).sub(night._sum.discountSnapshot ?? 0).toFixed(2);
      }
      for (const row of rows.values()) {
        row.receipts = cash.get(row.date)?.toFixed(2) ?? '0.00';
        if (row.sellableNights) row.occupancy = Math.round(10000 * row.soldNights / row.sellableNights) / 100;
      }
      return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10),
        timezone, currency, rows: [...rows.values()] };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async function json(kind: ReportKind, cookie: string, range: DateRange) {
    const { rows, ...meta } = await report(cookie, range);
    const { date: _, ...total } = project(kind, totals(rows));
    return { data: rows.map(row => project(kind, row)), meta: { ...meta, totals: total } };
  }

  @Controller('reports')
  class ReportsController {
    @Get('daily')
    @Header('Cache-Control', 'no-store')
    daily(@Headers('cookie') cookie: string, @Query() range: DateRange) { return json('daily', cookie, range); }

    @Get('revenue')
    @Header('Cache-Control', 'no-store')
    revenue(@Headers('cookie') cookie: string, @Query() range: DateRange) { return json('revenue', cookie, range); }

    @Get('occupancy')
    @Header('Cache-Control', 'no-store')
    occupancy(@Headers('cookie') cookie: string, @Query() range: DateRange) { return json('occupancy', cookie, range); }

    @Get('bookings')
    @Header('Cache-Control', 'no-store')
    bookings(@Headers('cookie') cookie: string, @Query() range: DateRange) { return json('bookings', cookie, range); }

    @Get('room-performance')
    @Header('Cache-Control', 'no-store')
    async roomPerformance(@Headers('cookie') cookie: string, @Query() range: DateRange) {
      const actor = await staff(cookie);
      if (actor.mustChangePassword || !['ADMIN', 'MANAGER'].includes(actor.role)) throw new ForbiddenException();
      const hotelId = actor.hotelId;
      return prisma.$transaction(async tx => {
        const hotel = await tx.hotel.findFirst({ where: { id: hotelId, active: true }, select: { timezone: true, currency: true } });
        if (!hotel) throw new NotFoundException();
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone: hotel.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        if ((range.start === undefined) !== (range.end === undefined)) throw new BadRequestException('Provide both dates');
        const start = dateOnly(range.start ?? today);
        const end = dateOnly(range.end ?? today);
        const length = (end.getTime() - start.getTime()) / dayMs + 1;
        if (length < 1 || length > 366) throw new BadRequestException('Invalid period');
        const [types, sold] = await Promise.all([
          tx.roomType.findMany({ where: { hotelId }, orderBy: [{ nameId: 'asc' }, { id: 'asc' }],
            select: { id: true, nameId: true, nameEn: true, roomByRoomType: {
              where: { activeFrom: { lte: end }, OR: [{ retiredAt: null }, { retiredAt: { gt: start } }] },
              select: { id: true, activeFrom: true, retiredAt: true, roomBlockByRoom: {
                where: { startDate: { lte: end }, endDate: { gt: start } },
                select: { startDate: true, endDate: true, cancelledAt: true },
              } },
            } } }),
          tx.reservationRoomNight.findMany({ where: { hotelId, actualSold: true, stayDate: { gte: start, lte: end } },
            select: { rateSnapshot: true, discountSnapshot: true, reservationRoom: { select: { roomTypeId: true } } } }),
        ]);
        const totalsByType = new Map<string, { nights: number; earned: Prisma.Decimal }>();
        for (const night of sold) {
          const type = night.reservationRoom.roomTypeId;
          const total = totalsByType.get(type) ?? { nights: 0, earned: new Prisma.Decimal(0) };
          total.nights++;
          total.earned = total.earned.add(night.rateSnapshot).sub(night.discountSnapshot);
          totalsByType.set(type, total);
        }
        const data = types.map(({ roomByRoomType, ...type }) => {
          let sellableNights = 0;
          for (const room of roomByRoomType) {
            for (let offset = 0; offset < length; offset++) {
              const day = new Date(start.getTime() + offset * dayMs);
              if (room.activeFrom > day || (room.retiredAt && room.retiredAt <= day)) continue;
              if (!room.roomBlockByRoom.some(block => block.startDate <= day && day < block.endDate &&
                (!block.cancelledAt || block.cancelledAt >= midnight(new Date(day.getTime() + dayMs), hotel.timezone)))) sellableNights++;
            }
          }
          const total = totalsByType.get(type.id) ?? { nights: 0, earned: new Prisma.Decimal(0) };
          return { ...type, sellableNights, soldNights: total.nights, earned: total.earned.toFixed(2),
            adr: total.nights ? total.earned.div(total.nights).toFixed(2) : null,
            revPar: sellableNights ? total.earned.div(sellableNights).toFixed(2) : null };
        });
        return { data, meta: { ...hotel, start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) } };
      }, { isolationLevel: 'RepeatableRead' });
    }

    @Get('export')
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 10, ttl: 60_000 } })
    async export(@Headers('cookie') cookie: string,
      @Query() query: DateRange & { format?: string; report?: string; locale?: string }) {
      const kind = query.report ?? 'daily';
      if (typeof kind !== 'string' || !Object.hasOwn(columns, kind) || (query.format !== 'pdf' && query.format !== 'xlsx') ||
          (query.locale !== undefined && query.locale !== 'id' && query.locale !== 'en')) {
        throw new BadRequestException('Invalid report export options');
      }
      const { rows, start, end, timezone, currency } = await report(cookie, query);
      const keys = columns[kind as ReportKind];
      const labels = keys.map(key => headers[key][query.locale === 'en' ? 1 : 0]);
      const exportedRows = [...rows, { ...totals(rows), date: 'Total' }];
      const filename = `velora-${kind}-${start}-${end}.${query.format}`;
      const disposition = `attachment; filename="${filename}"`;
      const metadata = `${start} - ${end} | ${timezone} | ${currency}`;
      if (query.format === 'xlsx') {
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Velora');
        sheet.addRow([metadata]);
        sheet.addRow(labels);
        sheet.getRow(2).font = { bold: true };
        for (const row of exportedRows) sheet.addRow(keys.map(key => row[key]));
        sheet.lastRow!.font = { bold: true };
        for (const column of sheet.columns) column.width = 21;
        return new StreamableFile(Buffer.from(await workbook.xlsx.writeBuffer()), {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition,
        });
      }

      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32 });
      const width = (doc.page.width - 64) / keys.length;
      const tableRow = (values: string[], y: number) => {
        values.forEach((value, index) => doc.text(value, 32 + index * width, y, { width: width - 5, lineBreak: false }));
      };
      let y = 0;
      const heading = () => {
        doc.font('Helvetica-Bold').fontSize(18).text(query.locale === 'en' ? 'Velora Hotel Report' : 'Laporan Velora Hotel', 32, 32);
        doc.font('Helvetica').fontSize(10).text(metadata, 32, 58);
        doc.font('Helvetica-Bold').fontSize(9);
        tableRow(labels, 83);
        doc.font('Helvetica');
        y = 101;
      };
      heading();
      for (const row of exportedRows) {
        if (y > doc.page.height - 48) { doc.addPage(); heading(); }
        if (row.date === 'Total') doc.font('Helvetica-Bold');
        tableRow(keys.map(key => String(row[key] ?? '-')), y);
        y += 15;
      }
      doc.end();
      return new StreamableFile(doc, { type: 'application/pdf', disposition });
    }
  }
  return ReportsController;
}
