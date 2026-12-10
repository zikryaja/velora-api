import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Headers, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { publicFacilityFields } from './facilities';

const locales = ['id', 'en'] as const;
const sections = ['hero', 'about', 'contact', 'benefits', 'facilities', 'faq', 'footer'] as const;
type Content = { title: string; body: string };
type CmsContent = Content & { imageId?: string; imageAlt?: string };
const mediaIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function content(value: unknown): CmsContent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Invalid content');
  const { title, body, imageId, imageAlt, ...extras } = value as Record<string, unknown>;
  if (Object.keys(extras).length || typeof title !== 'string' || typeof body !== 'string' ||
      !title.trim() || !body.trim() || title.length > 160 || body.length > 4000) {
    throw new BadRequestException('Provide a title and body for both languages');
  }
  if (imageId !== undefined && imageId !== null && (typeof imageId !== 'string' || !mediaIdPattern.test(imageId))) {
    throw new BadRequestException('Invalid image id');
  }
  if (imageAlt !== undefined && (typeof imageAlt !== 'string' || imageAlt.trim().length > 240)) {
    throw new BadRequestException('Invalid image alternative text');
  }
  if (imageId && (typeof imageAlt !== 'string' || !imageAlt.trim())) throw new BadRequestException('Image alternative text is required');
  return { title: title.trim(), body: body.trim(), ...(imageId ? { imageId, imageAlt: (imageAlt as string).trim() } : {}) };
}

export function createCmsControllers(prisma: PrismaClient, access: {
  assertOrigin(origin?: string): void;
  staff(cookie?: string): Promise<{ id: string; hotelId: string; role: string; mustChangePassword: boolean }>;
}) {
  async function admin(cookie: string) {
    const user = await access.staff(cookie);
    if (user.role !== 'ADMIN' || user.mustChangePassword) throw new ForbiddenException();
    return user;
  }

  async function transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await prisma.$transaction(work, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('CMS revision changed. Reload and try again.');
      }
      throw error;
    }
  }

  async function assertMedia(tx: Prisma.TransactionClient, hotelId: string, translations: { id: CmsContent; en: CmsContent }) {
    const ids = [...new Set([translations.id.imageId, translations.en.imageId].filter((id): id is string => Boolean(id)))];
    if (ids.length && await tx.mediaAsset.count({ where: { hotelId, id: { in: ids } } }) !== ids.length) {
      throw new BadRequestException('CMS image is unavailable for this hotel');
    }
  }

  @Controller('cms/sections')
  class CmsController {
    @Get()
    async list(@Headers('cookie') cookie: string) {
      const { hotelId } = await admin(cookie);
      const revisions = await prisma.cmsRevision.findMany({
        where: { hotelId, state: { in: ['DRAFT', 'PUBLISHED'] } },
        select: { id: true, sectionKey: true, locale: true, revision: true, state: true, structuredContent: true, publishedAt: true },
        orderBy: [{ sectionKey: 'asc' }, { revision: 'desc' }, { locale: 'asc' }],
      });
      return { data: revisions };
    }

    @Post()
    async create(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() input: unknown) {
      access.assertOrigin(origin);
      const user = await admin(cookie);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException();
      const { sectionKey, id, en, ...extras } = input as Record<string, unknown>;
      if (Object.keys(extras).length || typeof sectionKey !== 'string' || !sections.some(key => key === sectionKey)) {
        throw new BadRequestException('Unknown CMS section');
      }
      const translations = { id: content(id), en: content(en) };
      return transaction(async tx => {
        await assertMedia(tx, user.hotelId, translations);
        const scope = { hotelId: user.hotelId, sectionKey };
        const last = await tx.cmsRevision.aggregate({ where: scope, _max: { revision: true } });
        const revision = (last._max.revision ?? 0) + 1;
        await tx.cmsRevision.updateMany({ where: { ...scope, state: 'DRAFT' }, data: { state: 'ARCHIVED' } });
        const drafts = await Promise.all(locales.map(locale => tx.cmsRevision.create({
          data: { ...scope, locale, revision, state: 'DRAFT', structuredContent: translations[locale], updatedById: user.id },
          select: { id: true, locale: true, revision: true },
        })));
        return { data: drafts };
      });
    }

    @Patch(':id')
    async edit(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') draftId: string, @Body() input: unknown) {
      access.assertOrigin(origin);
      const user = await admin(cookie);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException();
      const { id, en, ...extras } = input as Record<string, unknown>;
      if (Object.keys(extras).length) throw new BadRequestException();
      const translations = { id: content(id), en: content(en) };
      return transaction(async tx => {
        await assertMedia(tx, user.hotelId, translations);
        const draft = await tx.cmsRevision.findFirst({ where: { id: draftId, hotelId: user.hotelId, state: 'DRAFT' } });
        if (!draft) throw new NotFoundException();
        const scope = { hotelId: user.hotelId, sectionKey: draft.sectionKey };
        const last = await tx.cmsRevision.aggregate({ where: scope, _max: { revision: true } });
        const archived = await tx.cmsRevision.updateMany({
          where: { ...scope, revision: draft.revision, state: 'DRAFT' }, data: { state: 'ARCHIVED' },
        });
        if (archived.count !== 2) throw new ConflictException('Draft pair changed');
        const drafts = await Promise.all(locales.map(locale => tx.cmsRevision.create({
          data: { ...scope, locale, revision: (last._max.revision ?? 0) + 1, state: 'DRAFT',
            structuredContent: translations[locale], updatedById: user.id },
          select: { id: true, locale: true, revision: true },
        })));
        return { data: drafts };
      });
    }

    @Post(':id/publish')
    async publish(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      access.assertOrigin(origin);
      const user = await admin(cookie);
      return transaction(async tx => {
        const draft = await tx.cmsRevision.findFirst({ where: { id, hotelId: user.hotelId, state: 'DRAFT' } });
        if (!draft) throw new NotFoundException();
        const scope = { hotelId: user.hotelId, sectionKey: draft.sectionKey };
        const pair = { ...scope, revision: draft.revision, state: 'DRAFT' as const };
        const drafts = await tx.cmsRevision.findMany({ where: pair });
        if (!locales.every(locale => drafts.some(item => item.locale === locale))) {
          throw new ConflictException('Both translations are required');
        }
        const translations = Object.fromEntries(drafts.map(item => [item.locale, content(item.structuredContent)])) as { id: CmsContent; en: CmsContent };
        await assertMedia(tx, user.hotelId, translations);
        await tx.cmsRevision.updateMany({ where: { ...scope, state: 'PUBLISHED' }, data: { state: 'ARCHIVED' } });
        const updated = await tx.cmsRevision.updateMany({
          where: pair, data: { state: 'PUBLISHED', publishedAt: new Date(), updatedById: user.id },
        });
        if (updated.count !== 2) throw new ConflictException('CMS revision changed');
        await tx.auditLog.create({ data: {
          hotelId: user.hotelId, actorId: user.id, action: 'PUBLISH', entityType: 'CMS_REVISION',
          entityId: draft.id, result: 'SUCCESS', requestId: randomUUID(),
        } });
        return { data: { sectionKey: draft.sectionKey, revision: draft.revision } };
      });
    }
  }

  @Controller('public/site')
  class PublicSiteController {
    @Get()
    async get() {
      const hotel = await prisma.hotel.findFirst({
        where: { active: true }, orderBy: { id: 'asc' },
        select: { name: true, timezone: true, currency: true, settings: { select: { checkInTime: true, checkOutTime: true } },
          facilityByHotel: {
            where: { active: true, published: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: publicFacilityFields,
          },
          cmsRevisionByHotel: {
            where: { state: 'PUBLISHED' }, orderBy: [{ sectionKey: 'asc' }, { locale: 'asc' }],
            select: { sectionKey: true, locale: true, structuredContent: true },
          },
        },
      });
      if (!hotel) throw new NotFoundException();
      const { cmsRevisionByHotel, facilityByHotel, ...profile } = hotel;
      const facilities = facilityByHotel.map(({ mediaId, ...facility }) => ({
        ...facility, ...(mediaId ? { imageUrl: `/api/v1/public/media/${mediaId}`, imageAltId: facility.nameId, imageAltEn: facility.nameEn } : {}),
      }));
      const sections = cmsRevisionByHotel.map(section => {
        const { imageId, imageAlt, ...structuredContent } = section.structuredContent as CmsContent;
        return { ...section, structuredContent: { ...structuredContent,
          ...(imageId ? { imageUrl: `/api/v1/public/media/${imageId}`, imageAlt } : {}),
        } };
      });
      return { data: { ...profile, sections, facilities } };
    }
  }

  return [CmsController, PublicSiteController];
}
