import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { config } from 'dotenv';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp = require('sharp');
import { createDatabaseAdapter } from './db-adapter';
import { PrismaClient } from './generated/prisma/client';
import { veloraAdditionalFacilities } from './velora-facility-catalog';

config();

const rooms = [
  {
    slug: 'deluxe-king', nameId: 'Deluxe King', nameEn: 'Deluxe King',
    descriptionId: 'Satu tempat tidur king, sentuhan kayu hangat, dan pemandangan kolam serta laut.',
    descriptionEn: 'One king bed, warm wood finishes, and views of the pool and sea.',
    capacity: 2, sizeM2: 42, baseRate: '1850000.00', image: 'deluxe-king.webp', numbers: ['101', '102'],
    altId: 'Kamar Deluxe King Velora dengan tempat tidur king dan pemandangan kolam',
    altEn: 'Velora Deluxe King room with a king bed and pool view',
  },
  {
    slug: 'premier-twin-queen', nameId: 'Premier Twin Queen', nameEn: 'Premier Twin Queen',
    descriptionId: 'Dua tempat tidur queen dengan ruang yang lapang untuk menginap bersama.',
    descriptionEn: 'Two queen beds with generous space for a shared stay.',
    capacity: 4, sizeM2: 58, baseRate: '2450000.00', image: 'premier-twin-queen.webp', numbers: ['201', '202'],
    altId: 'Kamar Premier Twin Queen Velora dengan dua tempat tidur queen',
    altEn: 'Velora Premier Twin Queen room with two queen beds',
  },
  {
    slug: 'ocean-suite', nameId: 'Ocean Suite', nameEn: 'Ocean Suite',
    descriptionId: 'Suite dengan tempat tidur king, area duduk, dan teras menghadap laut.',
    descriptionEn: 'A suite with a king bed, lounge area, and ocean-facing terrace.',
    capacity: 2, sizeM2: 85, baseRate: '4200000.00', image: 'ocean-suite.webp', numbers: ['301', '302'],
    altId: 'Ocean Suite Velora dengan tempat tidur king, area duduk, dan teras',
    altEn: 'Velora Ocean Suite with a king bed, lounge area, and terrace',
  },
] as const;

const facilities = [
  {
    nameId: 'Kolam Renang Infinity', nameEn: 'Infinity Pool',
    descriptionId: 'Berenang dengan pemandangan laut dan ruang bersantai di tepi kolam.',
    descriptionEn: 'Swim with ocean views and relax on the pool deck.',
    image: 'kolam-infinity.webp',
  },
  {
    nameId: 'Restoran Senja', nameEn: 'Senja Restaurant',
    descriptionId: 'Nikmati makan malam dalam suasana hangat dengan pemandangan laut.',
    descriptionEn: 'Enjoy dinner in a warm setting overlooking the sea.',
    image: 'restoran-senja.webp',
  },
  {
    nameId: 'Pemandian Air Hangat', nameEn: 'Warm-Water Bath',
    descriptionId: 'Ruang berendam yang tenang dengan batu alam dan taman tropis.',
    descriptionEn: 'A quiet bathing space with natural stone and tropical gardens.',
    image: 'pemandian-hangat.webp',
  },
  ...veloraAdditionalFacilities,
] as const;

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (process.env.NODE_ENV === 'production' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/velora_demo') {
    throw new Error('Velora catalog seed only runs against local velora_demo');
  }

  const prisma = new PrismaClient({ adapter: createDatabaseAdapter(url) });
  const sourceRoot = resolve('assets/velora');
  const storageRoot = resolve(process.env.MEDIA_STORAGE_PATH ?? 'local-storage/media');
  const written: string[] = [];
  let committed = false;
  try {
    const hotel = await prisma.hotel.findUnique({ where: { slug: 'velora-demo' }, select: { id: true, active: true } });
    const admin = hotel && await prisma.user.findFirst({
      where: { hotelId: hotel.id, role: 'ADMIN', active: true }, select: { id: true },
    });
    if (!hotel?.active || !admin) throw new Error('Active Velora demo hotel and admin are required');

    const existing = await Promise.all([
      prisma.roomType.count({ where: { hotelId: hotel.id } }),
      prisma.room.count({ where: { hotelId: hotel.id } }),
      prisma.facility.count({ where: { hotelId: hotel.id } }),
      prisma.reservation.count({ where: { hotelId: hotel.id } }),
    ]);
    if (existing.some(Boolean)) throw new Error('Catalog seed requires an empty local demo catalog and no reservations');

    const sourceNames = [...rooms.map(room => room.image), ...facilities.map(facility => facility.image)];
    const assets = await Promise.all(sourceNames.map(async name => {
      const bytes = await readFile(join(sourceRoot, name));
      const info = await sharp(bytes).metadata();
      if (info.format !== 'webp' || !info.width || !info.height || bytes.length > 5 * 1024 * 1024) {
        throw new Error(`Invalid catalog image: ${name}`);
      }
      return { name, bytes, width: info.width, height: info.height, key: `${randomUUID()}.webp` };
    }));
    await mkdir(storageRoot, { recursive: true });
    for (const asset of assets) {
      const destination = join(storageRoot, asset.key);
      await writeFile(destination, asset.bytes, { flag: 'wx' });
      written.push(destination);
    }

    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(new Date());
    const activeFrom = new Date(`${today}T00:00:00.000Z`);
    await prisma.$transaction(async tx => {
      if (await tx.roomType.count({ where: { hotelId: hotel.id } }) ||
          await tx.room.count({ where: { hotelId: hotel.id } }) ||
          await tx.facility.count({ where: { hotelId: hotel.id } })) {
        throw new Error('Demo catalog changed before seed completed');
      }
      const mediaIds = new Map<string, string>();
      for (const asset of assets) {
        const media = await tx.mediaAsset.create({ data: {
          hotelId: hotel.id, uploaderId: admin.id, storageKey: asset.key,
          mime: 'image/webp', byteSize: asset.bytes.length, width: asset.width, height: asset.height,
          md5Checksum: createHash('md5').update(asset.bytes).digest('hex'),
          sha256: createHash('sha256').update(asset.bytes).digest('hex'),
        }, select: { id: true } });
        mediaIds.set(asset.name, media.id);
      }
      for (const room of rooms) {
        const type = await tx.roomType.create({ data: {
          hotelId: hotel.id, slug: room.slug, nameId: room.nameId, nameEn: room.nameEn,
          descriptionId: room.descriptionId, descriptionEn: room.descriptionEn,
          capacity: room.capacity, sizeM2: room.sizeM2, baseRate: room.baseRate, published: true,
        }, select: { id: true } });
        await tx.roomImage.create({ data: {
          hotelId: hotel.id, roomTypeId: type.id, mediaId: mediaIds.get(room.image)!, position: 0,
          altId: room.altId, altEn: room.altEn,
        } });
        for (const number of room.numbers) {
          await tx.room.create({ data: {
            hotelId: hotel.id, roomTypeId: type.id, number, floor: Number(number[0]), activeFrom,
          } });
        }
      }
      for (const [position, facility] of facilities.entries()) {
        await tx.facility.create({ data: {
          hotelId: hotel.id, nameId: facility.nameId, nameEn: facility.nameEn,
          descriptionId: facility.descriptionId, descriptionEn: facility.descriptionEn,
          mediaId: mediaIds.get(facility.image)!, position, published: true,
        } });
      }
    }, { isolationLevel: 'Serializable', timeout: 30_000 });
    committed = true;
    console.log(`Velora demo catalog created: ${rooms.length} room types, ${facilities.length} facilities.`);
  } finally {
    if (!committed) await Promise.all(written.map(path => unlink(path).catch(() => {})));
    await prisma.$disconnect();
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Catalog seed failed');
  process.exitCode = 1;
});
