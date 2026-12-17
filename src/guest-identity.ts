import type { Prisma } from './generated/prisma/client';

export async function findMatchingGuest(tx: Prisma.TransactionClient, contact: {
  hotelId: string; fullName: string; email?: string | null; phone?: string | null;
}) {
  const { hotelId, email, phone } = contact;
  if (!email || !phone) return undefined;

  const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const normalizePhone = (value: string) => value.replace(/\D/g, '').replace(/^62(?=8)/, '0');
  const candidates = await tx.guest.findMany({
    where: { hotelId, email },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, fullName: true, email: true, phone: true, updatedAt: true },
  });
  return candidates.find(guest => guest.email?.toLowerCase() === email.toLowerCase() && guest.phone &&
    normalizeName(guest.fullName) === normalizeName(contact.fullName) &&
    normalizePhone(guest.phone) === normalizePhone(phone));
}
