import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { positiveInteger } from './catalog';
import { postedBalance } from './front-desk';

type Access = {
  staff(cookie?: string): Promise<{ id: string; hotelId: string; role: string; mustChangePassword: boolean }>;
  assertOrigin(origin?: string): void;
};

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const randomKey = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const paymentSelect = {
  id: true, reservationId: true, amount: true, currency: true, method: true,
  status: true, kind: true, postedAt: true,
} as const;

function paymentDto(row: Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>) {
  return { ...row, amount: row.amount.toFixed(2) };
}

function manualPayment(body: unknown): { reservationId: string; amount: Prisma.Decimal; method: 'CASH' | 'TRANSFER'; received: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid payment');
  const { reservationId, amount, method, received, ...extras } = body as Record<string, unknown>;
  if (Object.keys(extras).length || typeof reservationId !== 'string' || !uuid.test(reservationId) ||
      typeof amount !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(amount) ||
      (method !== 'CASH' && method !== 'TRANSFER') || typeof received !== 'boolean' || (!received && method !== 'TRANSFER')) {
    throw new BadRequestException('A valid manual payment and receipt confirmation are required');
  }
  const value = new Prisma.Decimal(amount);
  if (!value.gt(0)) throw new BadRequestException('Amount must be positive');
  return { reservationId: reservationId.toLowerCase(), amount: value, method, received };
}

export function createPaymentsController(prisma: PrismaClient, access: Access) {
  @Controller('payments')
  class PaymentsController {
    @Post('online/checkout')
    @Header('Cache-Control', 'no-store')
    onlineCheckout() {
      throw new ServiceUnavailableException({
        error: { code: 'ONLINE_PAYMENT_DISABLED', message: 'Online payment is coming soon.' },
      });
    }

    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@Headers('cookie') cookie: string, @Query('reservationId') reservationId?: string,
      @Query('page') rawPage?: string, @Query('limit') rawLimit?: string) {
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      if (reservationId !== undefined && (typeof reservationId !== 'string' || !uuid.test(reservationId))) {
        throw new BadRequestException('Invalid reservation ID');
      }
      const page = positiveInteger(rawPage, 1, 10000);
      const limit = positiveInteger(rawLimit, 25, 100);
      const where = { hotelId: actor.hotelId, reservationId };
      const [rows, total] = await prisma.$transaction([
        prisma.payment.findMany({
          where, select: paymentSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit, take: limit,
        }),
        prisma.payment.count({ where }),
      ]);
      return { data: rows.map(paymentDto), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }

    @Post()
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 20, ttl: 60_000 } })
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string,
      @Headers('idempotency-key') rawKey: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const actor = await access.staff(cookie);
      if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role)) throw new ForbiddenException();
      if (typeof rawKey !== 'string' || !randomKey.test(rawKey)) throw new BadRequestException('Idempotency-Key must be a UUID v4');

      const { reservationId, amount, method, received } = manualPayment(body);
      const hotelId = actor.hotelId;
      const scope = 'manual-payment:' + actor.id;
      const key = rawKey.toLowerCase();
      const requestHash = createHash('sha256').update(JSON.stringify(received
        ? [reservationId, method, amount.toFixed(2)] : [reservationId, method, amount.toFixed(2), received])).digest('hex');

      try {
        return await prisma.$transaction(async tx => {
          if (!(await tx.user.findFirst({ where: {
            id: actor.id, hotelId, active: true, mustChangePassword: false, role: { in: ['ADMIN', 'RECEPTIONIST'] },
          }, select: { id: true } }))) throw new ForbiddenException();

          const prior = await tx.idempotencyRecord.findUnique({ where: { hotelId_scope_key: { hotelId, scope, key } } });
          if (prior) {
            if (prior.requestHash !== requestHash || !prior.resultRef) throw new ConflictException('Payment key was already used');
            const payment = await tx.payment.findUniqueOrThrow({
              where: { hotelId_id: { hotelId, id: prior.resultRef } }, select: paymentSelect,
            });
            return { data: paymentDto(payment) };
          }

          const reservation = await tx.reservation.findFirst({
            where: { id: reservationId, hotelId },
            select: { status: true, version: true, total: true, policySnapshot: true, hotel: { select: { currency: true } } },
          });
          if (!reservation) throw new NotFoundException();
          if (reservation.status !== 'CONFIRMED' && reservation.status !== 'CHECKED_IN') {
            throw new ConflictException('Reservation does not accept manual payments');
          }
          const currency = (reservation.policySnapshot as { currency?: string } | null)?.currency ?? reservation.hotel.currency;
          const updated = await tx.reservation.updateMany({
            where: { id: reservationId, hotelId, version: reservation.version, status: reservation.status },
            data: { version: { increment: 1 } },
          });
          if (!updated.count) throw new ConflictException('Reservation changed');
          const balance = await postedBalance(tx, hotelId, reservationId, currency, reservation.total);
          if (amount.gt(balance)) throw new ConflictException('Payment exceeds the outstanding balance');

          const now = new Date();
          const payment = await tx.payment.create({ data: {
            hotelId, reservationId, amount, currency, method, status: received ? 'POSTED' : 'PENDING_VERIFICATION', kind: 'PAYMENT',
            postedAt: received ? now : null, verifiedById: received ? actor.id : null,
          }, select: paymentSelect });
          await tx.idempotencyRecord.create({ data: {
            hotelId, scope, key, requestHash, resultRef: payment.id, status: 201,
            expiresAt: new Date('9999-12-31T00:00:00.000Z'),
          } });
          await tx.auditLog.create({ data: {
            hotelId, actorId: actor.id, action: received ? 'POST_MANUAL_PAYMENT' : 'REGISTER_PENDING_PAYMENT', entityType: 'PAYMENT',
            entityId: payment.id, result: 'SUCCESS', requestId: randomUUID(),
          } });
          return { data: paymentDto(payment) };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
          throw new ConflictException('Concurrent payment. Retry with the same payment key.');
        }
        throw error;
      }
    }
  }

  return PaymentsController;
}
