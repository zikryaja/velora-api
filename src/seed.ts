import 'reflect-metadata';
import { config } from 'dotenv';
import { createDatabaseAdapter } from './db-adapter';
import { PrismaClient } from './generated/prisma/client';
import { passwordHash } from './auth';

config();

async function seed() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  const railway = Boolean(process.env.RAILWAY_SERVICE_ID) && url.hostname.endsWith('.railway.internal') &&
    process.env.BOOTSTRAP_RAILWAY_DEMO === 'true';
  const local = process.env.NODE_ENV !== 'production' && process.env.ALLOW_DEMO_SEED === 'true' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/velora_demo';
  if (!railway && !local) {
    throw new Error('Demo seed requires an explicitly enabled local or private Railway demo database');
  }

  const accounts = [
    { role: 'ADMIN', username: 'demo.admin', displayName: 'Admin Demo', password: process.env.DEMO_ADMIN_PASSWORD },
    { role: 'MANAGER', username: 'demo.manager', displayName: 'Manager Demo', password: process.env.DEMO_MANAGER_PASSWORD },
    { role: 'RECEPTIONIST', username: 'demo.reception', displayName: 'Resepsionis Demo', password: process.env.DEMO_RECEPTION_PASSWORD },
  ] as const;
  const passwords = accounts.map(account => account.password);
  const minLength = railway ? 16 : 8;
  if (passwords.some(password => !password || password.length < minLength || password.length > 128) ||
      new Set(passwords).size !== accounts.length) {
    throw new Error(`Set three distinct demo passwords of ${minLength}–128 characters`);
  }

  const prisma = new PrismaClient({ adapter: createDatabaseAdapter(url) });
  try {
    const users = await Promise.all(accounts.map(async ({ password, ...account }) => ({
      ...account, email: `${account.username}@example.test`, passwordHash: await passwordHash(password!),
    })));
    await prisma.$transaction(async tx => {
      const hotel = await tx.hotel.upsert({
        where: { slug: 'velora-demo' }, update: {},
        create: { slug: 'velora-demo', name: 'Velora Hotel Demo', settings: { create: {} } },
      });
      await tx.hotelSettings.upsert({ where: { hotelId: hotel.id }, update: {}, create: { hotelId: hotel.id } });

      for (const user of users) {
        const existing = await tx.user.findUnique({ where: { username: user.username } });
        if (existing && (existing.hotelId !== hotel.id || existing.role !== user.role)) {
          throw new Error('Demo account collides with an existing account');
        }
        if (!existing) await tx.user.create({ data: { ...user, hotelId: hotel.id } });
      }
    });
    console.log('Demo hotel, settings, and staff accounts are ready. Rooms, bookings, facilities, and website content are left empty for manual setup.');
  } finally {
    await prisma.$disconnect();
  }
}

void seed().catch(() => {
  console.error('Demo seed failed. Check the local database, migrations, and seed environment.');
  process.exitCode = 1;
});
