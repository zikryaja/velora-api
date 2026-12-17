import { createHash, createHmac, randomBytes } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, NotFoundException, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { sign, verify } from 'jsonwebtoken';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { dateOnly, dayMs, eligibleRooms } from './availability';
import { positiveInteger } from './catalog';
import { BookingSource, BookingStatus } from './generated/prisma/enums';
import { sendBookingEmail } from './booking-email';
import { findMatchingGuest } from './guest-identity';

function object(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new BadRequestException('Invalid request fields');
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException('Invalid text field');
  return value.trim();
}

function count(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException('Invalid guest or room count');
  }
  return value;
}

function stay(value: unknown) {
  const input = object(value, ['roomTypeId', 'checkInDate', 'checkOutDate', 'adults', 'children', 'roomCount']);
  return {
    roomTypeId: text(input.roomTypeId, 36),
    checkIn: dateOnly(input.checkInDate), checkOut: dateOnly(input.checkOutDate),
    adults: count(input.adults, 1, 300), children: count(input.children ?? 0, 0, 300),
    roomCount: count(input.roomCount, 1, 10),
  };
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const summarySelect = { bookingCode: true, status: true, checkInDate: true, checkOutDate: true, total: true } as const;
function summary(row: Prisma.ReservationGetPayload<{ select: typeof summarySelect }>) {
  return { ...row, total: row.total.toFixed(2), checkInDate: row.checkInDate.toISOString().slice(0, 10),
    checkOutDate: row.checkOutDate.toISOString().slice(0, 10) };
}

function trackingCriteria(body: unknown): Prisma.PublicAccessTokenWhereInput {
  const input = object(body, ['bookingCode', 'trackingToken', 'email']);
  const bookingCode = text(input.bookingCode, 32).toUpperCase();
  if (input.email !== undefined && input.trackingToken === undefined) {
    const email = text(input.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Invalid email');
    return {
      purpose: 'TRACK', revokedAt: null, expiresAt: { gt: new Date() }, hotel: { active: true },
      reservation: { bookingCode, source: 'PUBLIC', guest: { email } },
    };
  }
  if (input.email !== undefined) throw new BadRequestException('Invalid tracking fields');
  const token = text(input.trackingToken, 128);
  return { tokenHash: hash(token), purpose: 'TRACK', revokedAt: null, expiresAt: { gt: new Date() },
    reservation: { bookingCode }, hotel: { active: true } };
}

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };

export function createBookingControllers(prisma: PrismaClient, access: Access) {
  const configuredKey = process.env.JWT_SECRET;
  if (!configuredKey) throw new Error('JWT_SECRET is required');
  const quoteKey = createHmac('sha256', configuredKey).update('velora-booking-quotes').digest();
  const trackKey = createHmac('sha256', configuredKey).update('velora-booking-tracking').digest();
  const trackingToken = (hotelId: string, key: string) => createHmac('sha256', trackKey).update(hotelId + ':' + key).digest('base64url');
  const activeHotel = (db: Prisma.TransactionClient) => db.hotel.findFirst({
    where: { active: true }, orderBy: { id: 'asc' }, include: { settings: true },
  });

  async function plan(db: Prisma.TransactionClient, hotel: NonNullable<Awaited<ReturnType<typeof activeHotel>>>, input: ReturnType<typeof stay>) {
    const { checkIn, checkOut, adults, children, roomCount } = input;
    const nights = (checkOut.getTime() - checkIn.getTime()) / dayMs;
    const today = dateOnly(new Intl.DateTimeFormat('sv-SE', {
      timeZone: hotel.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date()));
    if (adults < roomCount || checkIn < today || nights < 1 || nights > (hotel.settings?.maxStayNights ?? 30)) {
      throw new BadRequestException('Invalid stay dates or guest count');
    }
    const type = await db.roomType.findFirst({
      where: { hotelId: hotel.id, id: input.roomTypeId, published: true, active: true },
      select: { id: true, capacity: true, baseRate: true },
    });
    if (!type) throw new NotFoundException('Room type unavailable');
    if (adults + children > type.capacity * roomCount) throw new BadRequestException('Room capacity exceeded');
    const rooms = await db.room.findMany({
      where: { ...eligibleRooms(checkIn, checkOut), hotelId: hotel.id, roomTypeId: type.id },
      orderBy: [{ number: 'asc' }, { id: 'asc' }], take: roomCount, select: { id: true },
    });
    if (rooms.length !== roomCount) throw new ConflictException('Requested rooms are no longer available');
    const rate = type.baseRate.toFixed(2);
    const total = type.baseRate.mul(nights).mul(roomCount);
    if (total.gte('1000000000000')) throw new BadRequestException('Booking total exceeds the supported amount');
    return { rooms, nights, rate, total, policyVersion: hotel.settings?.policyVersion ?? 1 };
  }

  @Controller('public')
  class BookingController {
    @Post('booking/quote')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    async quote(@Body() body: unknown) {
      const input = stay(body);
      const hotel = await activeHotel(prisma);
      if (!hotel) throw new NotFoundException();
      const result = await plan(prisma, hotel, input);
      const { checkIn, checkOut, ...guests } = input;
      const total = result.total.toFixed(2);
      const quoteId = sign({
        stay: { ...guests, checkInDate: checkIn.toISOString().slice(0, 10), checkOutDate: checkOut.toISOString().slice(0, 10) },
        hotelId: hotel.id, rate: result.rate, policyVersion: result.policyVersion, currency: hotel.currency,
      }, quoteKey, { algorithm: 'HS256', issuer: 'velora-bookings', expiresIn: '10m' });
      return { data: { quoteId, total, currency: hotel.currency, nights: result.nights, expiresInSeconds: 600 } };
    }

    @Post('bookings')
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 10, ttl: 60_000 } })
    book(@Headers('idempotency-key') rawKey: string, @Body() body: unknown) {
      return reserve(rawKey, body);
    }

    @Post('bookings/tracking-link')
    @HttpCode(202)
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 5, ttl: 60_000 } })
    async requestTrackingLink(@Body() body: unknown) {
      const input = object(body, ['bookingCode']);
      const bookingCode = text(input.bookingCode, 32).toUpperCase();
      const hotel = await activeHotel(prisma);
      const reservation = hotel && await prisma.reservation.findFirst({
        where: { hotelId: hotel.id, bookingCode, source: 'PUBLIC' },
        select: { id: true, guest: { select: { email: true } } },
      });
      if (hotel && reservation?.guest.email) {
        const original = await prisma.idempotencyRecord.findFirst({
          where: { hotelId: hotel.id, scope: 'public-bookings', resultRef: reservation.id, expiresAt: { gt: new Date() } },
          select: { key: true },
        });
        if (original) {
          const token = trackingToken(hotel.id, original.key);
          if (await prisma.publicAccessToken.findFirst({ where: trackingCriteria({ bookingCode, trackingToken: token }), select: { id: true } })) {
            await sendBookingEmail(reservation.guest.email, bookingCode, token, true);
          }
        }
      }
      return { data: { accepted: true } };
    }

    @Post('bookings/track')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 20, ttl: 60_000 } })
    async track(@Body() body: unknown) {
      const record = await prisma.publicAccessToken.findFirst({
        where: trackingCriteria(body),
        select: { reservation: { select: {
          ...summarySelect,
          guest: { select: { fullName: true } },
          reservationRoomByReservation: {
            select: { roomType: { select: { id: true, nameId: true, nameEn: true } } },
          },
        } } },
      });
      if (!record) throw new NotFoundException('Reservation unavailable');
      const { guest, reservationRoomByReservation, ...reservation } = record.reservation;
      const roomTypes = new Map<string, { nameId: string; nameEn: string; count: number }>();
      for (const { roomType } of reservationRoomByReservation) {
        const existing = roomTypes.get(roomType.id);
        if (existing) existing.count += 1;
        else roomTypes.set(roomType.id, { nameId: roomType.nameId, nameEn: roomType.nameEn, count: 1 });
      }
      return { data: { ...summary(reservation), guestName: guest.fullName, roomTypes: [...roomTypes.values()] } };
    }

    @Post('bookings/invoice')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 20, ttl: 60_000 } })
    async invoice(@Body() body: unknown) {
      const record = await prisma.publicAccessToken.findFirst({
        where: trackingCriteria(body),
        select: { reservation: { select: { invoiceByReservation: {
          where: { type: 'FINAL' }, orderBy: [{ version: 'desc' }, { issuedAt: 'desc' }], take: 1,
          select: { invoiceNo: true, issuedAt: true, snapshot: true },
        } } } },
      });
      const invoice = record?.reservation.invoiceByReservation[0];
      if (!invoice) throw new NotFoundException('Invoice unavailable');
      const snapshot = invoice.snapshot as Record<string, unknown> | null;
      const publicFields = ['hotelName', 'bookingCode', 'checkInDate', 'checkOutDate', 'currency', 'total', 'paid', 'balance'];
      const data = Object.fromEntries(publicFields.map(field => [field, snapshot?.[field]])
        .filter(([, value]) => typeof value === 'string'));
      return { data: { ...data, invoiceNo: invoice.invoiceNo, issuedAt: invoice.issuedAt } };
    }
  }

  async function reserve(rawKey: string, body: unknown, actor?: Staff) {
    const scope = actor ? 'walk-in:' + actor.id : 'public-bookings';
    if (typeof rawKey !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(rawKey)) {
      throw new BadRequestException('Idempotency-Key must be a random UUID');
    }
    const key = rawKey.toLowerCase();
    const input = object(body, ['quoteId', 'guest', 'paymentChoice', 'policyConsent']);
    if (input.policyConsent !== true || input.paymentChoice !== 'PAY_AT_HOTEL') {
      throw new BadRequestException('Consent and pay-at-hotel are required');
    }
    const quoteId = text(input.quoteId, 2500);
    const guest = object(input.guest, ['fullName', 'email', 'phone']);
    const contact = { fullName: text(guest.fullName, 120), email: text(guest.email, 254).toLowerCase(), phone: text(guest.phone, 32) };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email) || !/^\+?[0-9 ()-]{7,32}$/.test(contact.phone) ||
        contact.phone.replace(/\D/g, '').length < 7) throw new BadRequestException('Invalid contact');
    const requestHash = hash(JSON.stringify({ quoteId, contact }));
    try {
      const result = await prisma.$transaction(async tx => {
        const hotel = actor
          ? await tx.hotel.findFirst({ where: { id: actor.hotelId, active: true }, include: { settings: true } })
          : await activeHotel(tx);
        if (!hotel) throw new NotFoundException();
        const hotelId = hotel.id;
        const token = actor ? undefined : trackingToken(hotelId, key);
        if (actor && !(await tx.user.findFirst({ where: {
          id: actor.id, hotelId, active: true, mustChangePassword: false,
          role: { in: ['ADMIN', 'RECEPTIONIST'] },
        }, select: { id: true } }))) throw new ForbiddenException();
        const prior = await tx.idempotencyRecord.findUnique({ where: { hotelId_scope_key: { hotelId, scope, key } } });
        if (prior) {
          if (prior.requestHash !== requestHash || !prior.resultRef || prior.expiresAt <= new Date()) {
            throw new ConflictException('Booking key was already used');
          }
          const row = await tx.reservation.findUniqueOrThrow({ where: { hotelId_id: { hotelId, id: prior.resultRef } }, select: summarySelect });
          return { data: { ...summary(row), trackingToken: token }, created: false };
        }

        let claims;
        try {
          claims = verify(quoteId, quoteKey, { algorithms: ['HS256'], issuer: 'velora-bookings' });
        } catch {
          throw new ConflictException('Quote expired or invalid');
        }
        if (typeof claims === 'string' || claims.hotelId !== hotelId) throw new ConflictException('Quote no longer applies');
        const selection = stay(claims.stay);
        const quote = await plan(tx, hotel, selection);
        if (quote.rate !== claims.rate || quote.policyVersion !== claims.policyVersion || hotel.currency !== claims.currency) {
          throw new ConflictException('Price or policy changed. Request a new quote.');
        }

        const guestData = { hotelId, ...contact };
        const customer = await findMatchingGuest(tx, guestData) ??
          await tx.guest.create({ data: guestData, select: { id: true } });
        const booking = await tx.reservation.create({ data: {
          hotelId, guestId: customer.id, bookingCode: 'VL-' + randomBytes(8).toString('hex').toUpperCase(),
          source: actor ? 'WALK_IN' : 'PUBLIC', createdById: actor?.id,
          status: 'CONFIRMED', checkInDate: selection.checkIn, checkOutDate: selection.checkOut,
          guestCount: selection.adults + selection.children, total: quote.total,
          policySnapshot: { version: quote.policyVersion, paymentChoice: 'PAY_AT_HOTEL', currency: hotel.currency,
            checkInTime: hotel.settings?.checkInTime ?? '14:00', checkOutTime: hotel.settings?.checkOutTime ?? '12:00',
            cancelCutoffHours: hotel.settings?.cancelCutoffHours ?? 24 },
        }, select: { id: true, ...summarySelect } });
        const guests = selection.adults + selection.children;
        for (const [index, room] of quote.rooms.entries()) {
          const assignment = await tx.reservationRoom.create({ data: {
            hotelId, roomId: room.id, roomTypeId: selection.roomTypeId, reservationId: booking.id,
            guestCount: Math.floor(guests / selection.roomCount) + Number(index < guests % selection.roomCount), rateSnapshot: quote.rate,
          }, select: { id: true } });
          const nights = Array.from({ length: quote.nights }, (_, offset) => ({
            hotelId, reservationRoomId: assignment.id, stayDate: new Date(selection.checkIn.getTime() + offset * dayMs),
          }));
          await tx.reservationRoomNight.createMany({ data: nights.map(night => ({ ...night, rateSnapshot: quote.rate })) });
          await tx.inventoryNight.createMany({ data: nights.map(night => ({ ...night, roomId: room.id, kind: 'BOOKED' })) });
        }
        await tx.reservationEvent.create({ data: { hotelId, reservationId: booking.id, actorId: actor?.id, type: 'CREATED', status: 'CONFIRMED' } });
        const recipients = await tx.user.findMany({ where: {
          hotelId, active: true, role: { in: ['ADMIN', 'RECEPTIONIST'] },
          ...(actor ? { id: { not: actor.id } } : {}),
        }, select: { id: true } });
        if (recipients.length) await tx.notification.createMany({ data: recipients.map(recipient => ({
          hotelId, recipientId: recipient.id, type: 'BOOKING_CREATED', entityRef: booking.id,
        })) });
        const expiresAt = new Date(Math.max(Date.now() + 30 * dayMs, selection.checkOut.getTime() + 7 * dayMs));
        if (token) await tx.publicAccessToken.create({ data: { hotelId, reservationId: booking.id, tokenHash: hash(token), purpose: 'TRACK', expiresAt } });
        await tx.idempotencyRecord.create({ data: { hotelId, scope, key, requestHash, resultRef: booking.id, status: 201, expiresAt } });
        return { data: { ...summary(booking), trackingToken: token }, created: true };
      }, { isolationLevel: 'Serializable' });
      const token = result.data.trackingToken;
      if (!result.created || !token) return { data: result.data };
      const emailStatus = await sendBookingEmail(contact.email, result.data.bookingCode, token);
      return { data: { ...result.data, emailStatus } };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Concurrent booking. Retry with the same booking key.');
      }
      throw error;
    }
  }

  @Controller('reservations')
  class StaffReservationsController {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@Headers('cookie') cookie: string, @Query('page') rawPage?: string,
      @Query('limit') rawLimit?: string, @Query('status') rawStatus?: string,
      @Query('source') rawSource?: string, @Query('search') search?: string,
      @Query('date') rawDate?: string) {
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      const page = positiveInteger(rawPage, 1, 10000);
      const limit = positiveInteger(rawLimit, 25, 100);
      if (rawStatus !== undefined && !Object.values(BookingStatus).some(value => value === rawStatus)) {
        throw new BadRequestException('Invalid booking status');
      }
      if (rawSource !== undefined && !Object.values(BookingSource).some(value => value === rawSource)) {
        throw new BadRequestException('Invalid booking source');
      }
      const code = search === undefined ? undefined : text(search, 32).toUpperCase();
      if (code && !/^[A-Z0-9-]+$/.test(code)) throw new BadRequestException('Invalid booking code');
      const date = rawDate === undefined ? undefined : dateOnly(rawDate);
      const where: Prisma.ReservationWhereInput = {
        hotelId: actor.hotelId,
        status: rawStatus as BookingStatus | undefined,
        source: rawSource as BookingSource | undefined,
        bookingCode: code ? { startsWith: code } : undefined,
        checkInDate: date ? { lte: date } : undefined,
        checkOutDate: date ? { gt: date } : undefined,
      };
      const [rows, total] = await prisma.$transaction([
        prisma.reservation.findMany({
          where, select: { id: true, ...summarySelect, version: true, source: true, guestCount: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit,
        }),
        prisma.reservation.count({ where }),
      ]);
      return { data: rows.map(row => ({ ...row, ...summary(row) })), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Post()
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 10, ttl: 60_000 } })
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string,
      @Headers('idempotency-key') key: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
      return reserve(key, body, actor);
    }
  }
  return [BookingController, StaffReservationsController];
}
