import 'reflect-metadata';
import { config } from 'dotenv';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from './generated/prisma/client';

config();

const bookingCodes = ['VL-DEMO-PAST', 'VL-DEMO-STAY', 'VL-DEMO-FUTURE', 'VL-DEMO-CANCEL', 'VL-DEMO-NOSHOW'];
const seededRoomSlugs = ['superior', 'deluxe', 'suite'];
const seededRoomNumbers = [
  ...Array.from({ length: 20 }, (_, index) => String(101 + index)),
  ...Array.from({ length: 18 }, (_, index) => String(201 + index)),
  ...Array.from({ length: 10 }, (_, index) => String(301 + index)),
];

const publicContent = {
  hero: {
    id: ['Menginap dengan nyaman', 'Nikmati suasana tenang dan layanan hangat di Velora Hotel.'],
    en: ['Stay in comfort', 'Enjoy a calm setting and warm service at Velora Hotel.'],
  },
  about: {
    id: ['Tentang Velora', 'Velora Hotel menghadirkan pengalaman menginap yang nyaman untuk setiap perjalanan.'],
    en: ['About Velora', 'Velora Hotel offers a comfortable stay for every journey.'],
  },
  contact: {
    id: ['Hubungi kami', 'Tim resepsionis siap membantu kebutuhan selama Anda menginap.'],
    en: ['Contact us', 'Our reception team is ready to help during your stay.'],
  },
  benefits: {
    id: ['Kenyamanan yang diperhatikan', 'Kamar nyaman, proses reservasi mudah, dan layanan yang ramah.'],
    en: ['Comfort in every detail', 'Comfortable rooms, easy reservations, and friendly service.'],
  },
  facilities: {
    id: ['Fasilitas hotel', 'Nikmati fasilitas yang tersedia selama kunjungan Anda.'],
    en: ['Hotel facilities', 'Enjoy the facilities available during your visit.'],
  },
  faq: {
    id: ['Informasi menginap', 'Check-in mulai pukul 14.00 dan check-out pukul 12.00.'],
    en: ['Stay information', 'Check-in starts at 2:00 PM and check-out is at 12:00 PM.'],
  },
  footer: {
    id: ['Velora Hotel', 'Stay in Comfort, Live in Luxury.'],
    en: ['Velora Hotel', 'Stay in Comfort, Live in Luxury.'],
  },
} as const;

async function clearSeededContent() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true' ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/velora_demo') {
    throw new Error('Cleanup requires local velora_demo and ALLOW_DEMO_SEED=true');
  }

  const prisma = new PrismaClient({ adapter: new PrismaMariaDb(url.toString()) });
  try {
    const removed = await prisma.$transaction(async tx => {
      const hotel = await tx.hotel.findUnique({ where: { slug: 'velora-demo' }, select: { id: true } });
      if (!hotel) return { reservations: 0, rooms: 0, roomTypes: 0, facilities: 0, revisions: 0 };

      const reservations = await tx.reservation.findMany({
        where: { hotelId: hotel.id, bookingCode: { in: bookingCodes } },
        select: { id: true, guestId: true },
      });
      const reservationIds = reservations.map(row => row.id);
      const types = await tx.roomType.findMany({
        where: { hotelId: hotel.id, slug: { in: seededRoomSlugs } },
        select: { id: true, slug: true },
      });
      const typeIds = types.map(row => row.id);
      const rooms = typeIds.length
        ? await tx.room.findMany({ where: { hotelId: hotel.id, roomTypeId: { in: typeIds }, number: { in: seededRoomNumbers } }, select: { id: true, roomTypeId: true } })
        : [];
      const roomIds = rooms.map(row => row.id);

      if (typeIds.length) {
        const otherAssignments = await tx.reservationRoom.findMany({
          where: { hotelId: hotel.id, OR: [{ roomTypeId: { in: typeIds } }, ...(roomIds.length ? [{ roomId: { in: roomIds } }] : [])], ...(reservationIds.length ? { reservationId: { notIn: reservationIds } } : {}) },
          select: { id: true },
        });
        if (otherAssignments.length) throw new Error('Demo rooms are referenced by non-demo reservations; cleanup was stopped to preserve them.');
      }

      const demoBlocks = roomIds.length ? await tx.roomBlock.findMany({
        where: { hotelId: hotel.id, roomId: { in: roomIds }, reason: 'Perawatan berkala (data demo)' },
        select: { id: true },
      }) : [];
      const demoBlockIds = demoBlocks.map(row => row.id);
      const fixtureAssignments = reservationIds.length ? await tx.reservationRoom.findMany({
        where: { hotelId: hotel.id, reservationId: { in: reservationIds } }, select: { id: true },
      }) : [];
      const assignmentIds = fixtureAssignments.map(row => row.id);

      if (roomIds.length) {
        const [images, otherBlocks, otherStatusLogs, otherInventory] = await Promise.all([
          tx.roomImage.count({ where: { hotelId: hotel.id, OR: [{ roomId: { in: roomIds } }, ...(typeIds.length ? [{ roomTypeId: { in: typeIds } }] : [])] } }),
          tx.roomBlock.count({ where: { hotelId: hotel.id, roomId: { in: roomIds }, ...(demoBlockIds.length ? { id: { notIn: demoBlockIds } } : {}) } }),
          tx.roomStatusLog.count({ where: { hotelId: hotel.id, roomId: { in: roomIds }, reason: { not: 'Perawatan berkala (data demo)' } } }),
          tx.inventoryNight.count({ where: { hotelId: hotel.id, roomId: { in: roomIds }, ...(assignmentIds.length || demoBlockIds.length ? { NOT: { OR: [
            ...(assignmentIds.length ? [{ reservationRoomId: { in: assignmentIds } }] : []),
            ...(demoBlockIds.length ? [{ roomBlockId: { in: demoBlockIds } }] : []),
          ] } } : {}) } }),
        ]);
        if (images || otherBlocks || otherStatusLogs || otherInventory) {
          throw new Error('Seeded rooms have images or non-demo operational records; cleanup was stopped to preserve them.');
        }
      }

      if (reservationIds.length) {
        await tx.notification.deleteMany({ where: { hotelId: hotel.id, entityRef: { in: reservationIds } } });
        await tx.publicAccessToken.deleteMany({ where: { hotelId: hotel.id, reservationId: { in: reservationIds } } });
        await tx.invoice.deleteMany({ where: { hotelId: hotel.id, reservationId: { in: reservationIds } } });
        await tx.payment.deleteMany({ where: { hotelId: hotel.id, reservationId: { in: reservationIds } } });
        await tx.reservationEvent.deleteMany({ where: { hotelId: hotel.id, reservationId: { in: reservationIds } } });
      }
      if (assignmentIds.length) {
        await tx.inventoryNight.deleteMany({ where: { hotelId: hotel.id, reservationRoomId: { in: assignmentIds } } });
        await tx.reservationRoomNight.deleteMany({ where: { hotelId: hotel.id, reservationRoomId: { in: assignmentIds } } });
        await tx.reservationRoom.deleteMany({ where: { hotelId: hotel.id, id: { in: assignmentIds } } });
      }
      if (demoBlockIds.length) {
        await tx.inventoryNight.deleteMany({ where: { hotelId: hotel.id, roomBlockId: { in: demoBlockIds } } });
        await tx.roomBlock.deleteMany({ where: { hotelId: hotel.id, id: { in: demoBlockIds } } });
      }
      if (reservationIds.length) await tx.reservation.deleteMany({ where: { hotelId: hotel.id, id: { in: reservationIds } } });

      const guestIds = [...new Set(reservations.map(row => row.guestId))];
      if (guestIds.length) {
        const guestIdsInUse = new Set((await tx.reservation.findMany({ where: { hotelId: hotel.id, guestId: { in: guestIds } }, select: { guestId: true } })).map(row => row.guestId));
        await tx.guest.deleteMany({ where: { hotelId: hotel.id, id: { in: guestIds.filter(id => !guestIdsInUse.has(id)) }, email: { in: ['andi.demo@example.test', 'salsa.demo@example.test', 'rizky.demo@example.test', 'dewi.demo@example.test', 'bima.demo@example.test'] } } });
      }

      if (roomIds.length) {
        await tx.roomStatusLog.deleteMany({ where: { hotelId: hotel.id, roomId: { in: roomIds }, reason: 'Perawatan berkala (data demo)' } });
        await tx.room.deleteMany({ where: { hotelId: hotel.id, id: { in: roomIds } } });
      }
      const unusedTypeIds: string[] = [];
      for (const type of types) {
        if (await tx.room.count({ where: { hotelId: hotel.id, roomTypeId: type.id } }) === 0 &&
            await tx.reservationRoom.count({ where: { hotelId: hotel.id, roomTypeId: type.id } }) === 0 &&
            await tx.roomImage.count({ where: { hotelId: hotel.id, roomTypeId: type.id } }) === 0) unusedTypeIds.push(type.id);
      }
      if (unusedTypeIds.length) await tx.roomType.deleteMany({ where: { hotelId: hotel.id, id: { in: unusedTypeIds } } });

      const facilities = await tx.facility.findMany({ where: { hotelId: hotel.id }, select: { id: true, nameId: true, nameEn: true, descriptionId: true, descriptionEn: true, position: true, published: true, active: true, mediaId: true } });
      const facilityData = [
        ['Kolam Renang', 'Swimming Pool', 'Kolam renang untuk bersantai.', 'A relaxing swimming pool.', 1],
        ['Restoran', 'Restaurant', 'Pilihan hidangan untuk tamu hotel.', 'Dining options for hotel guests.', 2],
        ['Wi-Fi', 'Wi-Fi', 'Wi-Fi tersedia di area hotel.', 'Wi-Fi is available throughout the hotel.', 3],
      ] as const;
      const facilityIds = facilities.filter(row => row.published && row.active && row.mediaId === null &&
        facilityData.some(([idName, enName, idDescription, enDescription, position]) => row.nameId === idName && row.nameEn === enName && row.descriptionId === idDescription && row.descriptionEn === enDescription && row.position === position)).map(row => row.id);
      if (facilityIds.length) await tx.facility.deleteMany({ where: { hotelId: hotel.id, id: { in: facilityIds } } });

      const admin = await tx.user.findUnique({ where: { username: 'demo.admin' }, select: { id: true, hotelId: true } });
      let revisionIds: string[] = [];
      if (admin?.hotelId === hotel.id) {
        const revisions = await tx.cmsRevision.findMany({ where: { hotelId: hotel.id, updatedById: admin.id, revision: 1, state: 'PUBLISHED' }, select: { id: true, sectionKey: true, locale: true, structuredContent: true } });
        revisionIds = revisions.filter(row => {
          const content = publicContent[row.sectionKey as keyof typeof publicContent];
          if (!content || (row.locale !== 'id' && row.locale !== 'en')) return false;
          const [title, body] = content[row.locale];
          const value = row.structuredContent as { title?: unknown; body?: unknown; imageUrl?: unknown };
          return value?.title === title && value?.body === body && value?.imageUrl === undefined;
        }).map(row => row.id);
        if (revisionIds.length) await tx.cmsRevision.deleteMany({ where: { hotelId: hotel.id, id: { in: revisionIds } } });
      }

      return { reservations: reservationIds.length, rooms: roomIds.length, roomTypes: unusedTypeIds.length, facilities: facilityIds.length, revisions: revisionIds.length };
    }, { timeout: 30_000 });
    console.log(`Removed known seeded demo content: ${removed.reservations} reservations, ${removed.rooms} rooms, ${removed.roomTypes} room types, ${removed.facilities} facilities, ${removed.revisions} website revisions. Staff accounts, hotel settings, and unrelated records were preserved.`);
  } finally {
    await prisma.$disconnect();
  }
}

void clearSeededContent().catch(() => {
  console.error('Demo content cleanup failed or stopped to preserve unrelated data. Check the local database and its records.');
  process.exitCode = 1;
});
