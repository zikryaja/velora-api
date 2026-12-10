import 'reflect-metadata';
import { config } from 'dotenv';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from './generated/prisma/client';
import { passwordHash } from './auth';

config();

async function seed() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true' ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/velora_demo') {
    throw new Error('Demo seed requires local velora_demo and ALLOW_DEMO_SEED=true');
  }

  const accounts = [
    { role: 'ADMIN', username: 'demo.admin', displayName: 'Admin Demo', password: process.env.DEMO_ADMIN_PASSWORD },
    { role: 'MANAGER', username: 'demo.manager', displayName: 'Manager Demo', password: process.env.DEMO_MANAGER_PASSWORD },
    { role: 'RECEPTIONIST', username: 'demo.reception', displayName: 'Resepsionis Demo', password: process.env.DEMO_RECEPTION_PASSWORD },
  ] as const;
  const passwords = accounts.map(account => account.password);
  if (passwords.some(password => !password || password.length < 12 || password.length > 128) ||
      new Set(passwords).size !== accounts.length) {
    throw new Error('Set three distinct demo passwords of 12–128 characters');
  }

  const prisma = new PrismaClient({ adapter: new PrismaMariaDb(url.toString()) });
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
