import { Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Param, StreamableFile } from '@nestjs/common';
import PDFDocument = require('pdfkit');
import type { PrismaClient } from './generated/prisma/client';

type Staff = { hotelId: string; role: string; mustChangePassword: boolean };

const invoiceFields = { id: true, reservationId: true, invoiceNo: true, type: true, issuedAt: true, version: true } as const;

export function createInvoicesController(prisma: PrismaClient, staff: (cookie?: string) => Promise<Staff>) {
  @Controller('invoices')
  class InvoicesController {
    @Get(':id/pdf')
    @Header('Cache-Control', 'no-store')
    async pdf(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const actor = await staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      const invoice = await prisma.invoice.findFirst({
        where: { id, hotelId: actor.hotelId, type: 'FINAL' },
        select: { invoiceNo: true, issuedAt: true, snapshot: true },
      });
      if (!invoice) throw new NotFoundException();
      const snapshot = invoice.snapshot as Record<string, unknown> | null;
      const value = (key: string) => typeof snapshot?.[key] === 'string' ? String(snapshot[key]) : '-';
      const doc = new PDFDocument({ size: 'A4', margin: 48 });
      doc.fillColor('#765A2C').fontSize(24).text(value('hotelName'));
      doc.moveDown().fillColor('#151515').fontSize(16).text('Invoice ' + invoice.invoiceNo);
      doc.fontSize(11).moveDown().text('Issued: ' + invoice.issuedAt.toISOString().slice(0, 10));
      doc.text('Booking: ' + value('bookingCode'));
      doc.text('Stay: ' + value('checkInDate') + ' - ' + value('checkOutDate'));
      if (actor.role !== 'MANAGER') doc.text('Guest: ' + value('guestName'));
      doc.moveDown().text('Total: ' + value('currency') + ' ' + value('total'));
      doc.text('Paid: ' + value('paid')).text('Balance: ' + value('balance'));
      doc.end();
      return new StreamableFile(doc, { type: 'application/pdf', disposition: 'attachment; filename="velora-invoice.pdf"' });
    }

    @Get(':id')
    @Header('Cache-Control', 'no-store')
    async detail(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const actor = await staff(cookie);
      if (actor.mustChangePassword) throw new ForbiddenException();
      const invoice = await prisma.invoice.findFirst({
        where: { id, hotelId: actor.hotelId, type: 'FINAL' },
        select: { ...invoiceFields, snapshot: true },
      });
      if (!invoice) throw new NotFoundException();
      const { snapshot, ...metadata } = invoice;
      if (actor.role === 'ADMIN' || actor.role === 'RECEPTIONIST') return { data: invoice };

      const totals = snapshot as { currency?: string; total?: string; balance?: string; paid?: string } | null;
      return { data: { ...metadata, snapshot: {
        currency: totals?.currency, total: totals?.total, balance: totals?.balance, paid: totals?.paid,
      } } };
    }
  }
  return InvoicesController;
}
