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

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (process.env.NODE_ENV === 'production' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/velora_demo') throw new Error('Facility seed only runs against local velora_demo');

  const prisma = new PrismaClient({ adapter: createDatabaseAdapter(url) });
  const storage = resolve(process.env.MEDIA_STORAGE_PATH ?? 'local-storage/media');
  const written: string[] = [];
  let committed = false;
  try {
    const hotel = await prisma.hotel.findUnique({ where: { slug: 'velora-demo' }, select: { id: true, active: true } });
    const admin = hotel && await prisma.user.findFirst({ where: { hotelId: hotel.id, role: 'ADMIN', active: true }, select: { id: true } });
    if (!hotel?.active || !admin) throw new Error('Active Velora demo hotel and admin are required');
    const images = await Promise.all(veloraAdditionalFacilities.map(async item => {
      const bytes = await readFile(resolve('assets/velora', item.image));
      const info = await sharp(bytes).metadata();
      if (info.format !== 'webp' || !info.width || !info.height || bytes.length > 5 * 1024 * 1024) {
        throw new Error('Invalid facility image');
      }
      return { bytes, width: info.width, height: info.height };
    }));
    await mkdir(storage, { recursive: true });
    const count = await prisma.$transaction(async tx => {
      const last = await tx.facility.findFirst({ where: { hotelId: hotel.id }, orderBy: { position: 'desc' }, select: { position: true } });
      let position = (last?.position ?? -1) + 1;
      let created = 0;
      for (const [index, item] of veloraAdditionalFacilities.entries()) {
        const exists = await tx.facility.findFirst({ where: { hotelId: hotel.id, OR: [{ nameId: item.nameId }, { nameEn: item.nameEn }] }, select: { id: true } });
        if (exists) continue;
        if (position > 10000) throw new Error('Facility position limit reached');
        const image = images[index];
        const key = `${randomUUID()}.webp`;
        const path = join(storage, key);
        await writeFile(path, image.bytes, { flag: 'wx' });
        written.push(path);
        const media = await tx.mediaAsset.create({ data: {
          hotelId: hotel.id, uploaderId: admin.id, storageKey: key, mime: 'image/webp', byteSize: image.bytes.length,
          width: image.width, height: image.height, md5Checksum: createHash('md5').update(image.bytes).digest('hex'),
          sha256: createHash('sha256').update(image.bytes).digest('hex'),
        }, select: { id: true } });
        const facility = await tx.facility.create({ data: {
          hotelId: hotel.id, nameId: item.nameId, nameEn: item.nameEn, descriptionId: item.descriptionId,
          descriptionEn: item.descriptionEn, mediaId: media.id, position: position++, published: true,
        }, select: { id: true } });
        await tx.auditLog.create({ data: { hotelId: hotel.id, actorId: admin.id, action: 'CREATE_FACILITY',
          entityType: 'FACILITY', entityId: facility.id, result: 'SUCCESS', requestId: randomUUID() } });
        created++;
      }
      return created;
    }, { isolationLevel: 'Serializable', timeout: 30_000 });
    committed = true;
    console.log(`${count} Velora demo facilities added.`);
  } finally {
    if (!committed) await Promise.all(written.map(path => unlink(path).catch(() => {})));
    await prisma.$disconnect();
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Facility seed failed');
  process.exitCode = 1;
});
