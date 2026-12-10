import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Header, Headers, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { postedBalance } from './front-desk';

type Access = {
  staff(cookie?: string): Promise<{ id: string; hotelId: string; role: string; mustChangePassword: boolean }>;
  assertOrigin(origin?: string): void;
};
type Operation = 'verify' | 'reject' | 'reverse';
const view = { id: true, status: true, kind: true, amount: true, currency: true, relatedPaymentId: true } as const;

export function createPaymentActionsController(prisma: PrismaClient, access: Access) {
  async function run(cookie: string, origin: string, id: string, body: unknown, operation: Operation) {
    access.assertOrigin(origin);
    const actor = await access.staff(cookie);
    if (actor.mustChangePassword || !['ADMIN', 'RECEPTIONIST'].includes(actor.role) ||
        (operation === 'reverse' && actor.role !== 'ADMIN')) throw new ForbiddenException();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException();
    const { version, reason, amount, kind, ...extras } = body as Record<string, unknown>;
    if (Object.keys(extras).length || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 ||
        typeof reason !== 'string' || !reason.trim() || reason.length > 500 ||
        (operation !== 'reverse' && (amount !== undefined || kind !== undefined))) throw new BadRequestException('Invalid payment action');
    let reversal: { amount: Prisma.Decimal; kind: 'REFUND' | 'VOID' } | undefined;
    if (operation === 'reverse') {
      if (typeof amount !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(amount) ||
          (kind !== 'REFUND' && kind !== 'VOID')) throw new BadRequestException('Invalid reversal');
      const value = new Prisma.Decimal(amount);
      if (!value.gt(0)) throw new BadRequestException('Amount must be positive');
      reversal = { amount: value, kind };
    }
    const hotelId = actor.hotelId;
    try {
      return await prisma.$transaction(async tx => {
        if (!(await tx.user.findFirst({ where: { id: actor.id, hotelId, active: true,
          role: { in: operation === 'reverse' ? ['ADMIN'] : ['ADMIN', 'RECEPTIONIST'] },
          mustChangePassword: false }, select: { id: true } }))) throw new ForbiddenException();
        const payment = await tx.payment.findFirst({ where: { id, hotelId, kind: 'PAYMENT', method: { in: ['CASH', 'TRANSFER'] } } });
        if (!payment) throw new NotFoundException();
        const reservation = await tx.reservation.findFirst({ where: { id: payment.reservationId, hotelId },
          select: { id: true, total: true, status: true, version: true, hotel: { select: { currency: true } }, policySnapshot: true } });
        if (!reservation) throw new NotFoundException();
        const currency = (reservation.policySnapshot as { currency?: string } | null)?.currency ?? reservation.hotel.currency;
        if (currency !== payment.currency || !(await tx.reservation.updateMany({
          where: { hotelId, id: reservation.id, version, status: reservation.status },
          data: { version: { increment: 1 } },
        })).count) throw new ConflictException('Reservation changed');
        let result;
        if (reversal) {
          if (payment.status !== 'POSTED' || !payment.postedAt) throw new ConflictException('Payment is not posted');
          const prior = await tx.payment.aggregate({ where: { hotelId, reservationId: reservation.id, relatedPaymentId: id,
            kind: { in: ['REFUND', 'VOID'] }, status: 'POSTED' }, _sum: { amount: true } });
          const remaining = payment.amount.sub(prior._sum.amount ?? 0);
          if (reversal.amount.gt(remaining) || (reversal.kind === 'VOID' && !reversal.amount.eq(remaining))) {
            throw new ConflictException('Reversal exceeds remaining amount or void is partial');
          }
          result = await tx.payment.create({ data: {
            ...reversal, hotelId, reservationId: reservation.id, relatedPaymentId: id, method: payment.method,
            currency, status: 'POSTED', postedAt: new Date(), verifiedById: actor.id,
          }, select: view });
        } else {
          if (payment.status !== 'PENDING_VERIFICATION') throw new ConflictException('Payment is not pending');
          if (operation === 'verify') {
            if (!['CONFIRMED', 'CHECKED_IN'].includes(reservation.status)) throw new ConflictException('Reservation is closed');
            const balance = await postedBalance(tx, hotelId, reservation.id, currency, reservation.total);
            if (payment.amount.gt(balance)) throw new ConflictException('Payment exceeds remaining balance');
          }
          result = await tx.payment.update({ where: { id, hotelId }, data: {
            status: operation === 'verify' ? 'POSTED' : 'REJECTED', verifiedById: actor.id,
            postedAt: operation === 'verify' ? new Date() : null,
          }, select: view });
        }
        await tx.auditLog.create({ data: { hotelId, actorId: actor.id, action: operation.toUpperCase() + '_PAYMENT',
          entityType: 'PAYMENT', entityId: result.id, result: 'SUCCESS', requestId: randomUUID() } });
        await tx.reservationEvent.create({ data: { hotelId, reservationId: reservation.id, actorId: actor.id,
          type: operation.toUpperCase() + '_PAYMENT', status: reservation.status, metadata: { reason: reason.trim(), paymentId: result.id } } });
        return { data: { ...result, amount: result.amount.toFixed(2), reservationVersion: version + 1 } };
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw new ConflictException('Concurrent payment action');
      throw error;
    }
  }

  @Controller('payments')
  class PaymentActionsController {
    @Post(':id/verify')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    verify(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return run(cookie, origin, id, body, 'verify');
    }

    @Post(':id/reject')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    reject(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return run(cookie, origin, id, body, 'reject');
    }

    @Post(':id/reverse')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    reverse(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string, @Body() body: unknown) {
      return run(cookie, origin, id, body, 'reverse');
    }
  }
  return PaymentActionsController;
}
