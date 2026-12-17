import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, Header, Headers, NotFoundException, Param, Post, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import sharp = require('sharp');
import { Prisma, type PrismaClient } from './generated/prisma/client';

type Staff = { id: string; hotelId: string; role: string; mustChangePassword: boolean };
type Access = { staff(cookie?: string): Promise<Staff>; assertOrigin(origin?: string): void };
const limit = 5 * 1024 * 1024;
const formats: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const fields = { id: true, mime: true, byteSize: true, width: true, height: true, md5Checksum: true } as const;

export function createMediaController(prisma: PrismaClient, access: Access) {
  const root = resolve(process.env.MEDIA_STORAGE_PATH ?? 'local-storage/media');
  async function admin(cookie: string, origin: string) {
    access.assertOrigin(origin);
    const actor = await access.staff(cookie);
    if (actor.role !== 'ADMIN' || actor.mustChangePassword) throw new ForbiddenException();
    return actor;
  }

  async function verify(tx: Prisma.TransactionClient, actor: Staff) {
    if (!(await tx.user.findFirst({ where: { id: actor.id, hotelId: actor.hotelId, active: true,
      role: 'ADMIN', mustChangePassword: false }, select: { id: true } }))) throw new ForbiddenException();
  }

  @Controller('media')
  class MediaController {
    @Get(':id')
    @Header('Content-Type', 'image/webp')
    @Header('Cache-Control', 'no-store')
    async preview(@Headers('cookie') cookie: string, @Param('id') id: string) {
      const actor = await access.staff(cookie);
      if (actor.role !== 'ADMIN' || actor.mustChangePassword) throw new ForbiddenException();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new NotFoundException();
      const asset = await prisma.mediaAsset.findFirst({ where: { id, hotelId: actor.hotelId }, select: { storageKey: true, mime: true } });
      if (!asset || asset.mime !== 'image/webp' || !/^[a-f0-9-]{36}\.webp$/.test(asset.storageKey)) throw new NotFoundException();
      const path = join(root, asset.storageKey);
      const file = await stat(path).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!file?.isFile()) throw new NotFoundException();
      return new StreamableFile(createReadStream(path), { type: 'image/webp', length: file.size, disposition: 'inline' });
    }

    @Post()
    @UseInterceptors(FileInterceptor('file', { limits: { fileSize: limit, files: 1, fields: 0 } }))
    async upload(@Headers('cookie') cookie: string, @Headers('origin') origin: string,
      @UploadedFile() input: { buffer?: Buffer; mimetype?: string } | undefined) {
      const actor = await admin(cookie, origin);
      if (!input?.buffer?.length || input.buffer.length > limit) throw new BadRequestException('An image under 5 MB is required');
      let image;
      try {
        const decoder = sharp(input.buffer, { failOn: 'warning', limitInputPixels: 16_000_000 });
        const info = await decoder.metadata();
        if (!info.format || !Object.hasOwn(formats, info.format) || formats[info.format] !== input.mimetype ||
            (info.pages ?? 1) !== 1) throw new Error('Unsupported raster');
        image = await decoder.rotate().resize({ width: 2560, height: 2560, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 85 }).toBuffer({ resolveWithObject: true });
      } catch {
        throw new BadRequestException('Invalid or unsupported raster image');
      }
      if (image.data.length > limit) throw new BadRequestException('Processed image exceeds 5 MB');
      const storageKey = randomUUID() + '.webp';
      await mkdir(root, { recursive: true });
      const path = join(root, storageKey);
      await writeFile(path, image.data, { flag: 'wx' });
      try {
        const data = await prisma.$transaction(async tx => {
          await verify(tx, actor);
          const asset = await tx.mediaAsset.create({ data: {
            hotelId: actor.hotelId, uploaderId: actor.id, storageKey, mime: 'image/webp', byteSize: image.data.length,
            width: image.info.width, height: image.info.height, md5Checksum: createHash('md5').update(image.data).digest('hex'),
            sha256: createHash('sha256').update(image.data).digest('hex'),
          }, select: fields });
          await tx.auditLog.create({ data: { hotelId: actor.hotelId, actorId: actor.id, action: 'UPLOAD_MEDIA',
            entityType: 'MEDIA', entityId: asset.id, result: 'SUCCESS', requestId: randomUUID() } });
          return asset;
        });
        return { data };
      } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
      }
    }

    @Delete(':id')
    async remove(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Param('id') id: string) {
      const actor = await admin(cookie, origin);
      const hotelId = actor.hotelId;
      try {
        const storageKey = await prisma.$transaction(async tx => {
          await verify(tx, actor);
          const asset = await tx.mediaAsset.findFirst({ where: { id, hotelId }, select: { storageKey: true } });
          if (!asset) throw new NotFoundException();
          if (!/^[a-f0-9-]{36}\.webp$/.test(asset.storageKey)) throw new ConflictException('Unsupported storage key');
          const cmsRows = await tx.cmsRevision.findMany({ where: { hotelId, state: { in: ['DRAFT', 'PUBLISHED'] } }, select: { structuredContent: true } });
          if (cmsRows.some(row => !!row.structuredContent && typeof row.structuredContent === 'object' &&
            !Array.isArray(row.structuredContent) && row.structuredContent.imageId === id)) {
            throw new ConflictException('Media is referenced by published or draft website content');
          }
          const path = join(root, asset.storageKey);
          const file = await stat(path).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
          });
          if (file && !file.isFile()) throw new ConflictException('Stored media is not a file');
          await tx.mediaAsset.delete({ where: { id, hotelId } });
          await tx.auditLog.create({ data: { hotelId, actorId: actor.id, action: 'DELETE_MEDIA',
            entityType: 'MEDIA', entityId: id, result: 'SUCCESS', requestId: randomUUID() } });
          return asset.storageKey;
        }, { isolationLevel: 'Serializable' });
        let cleanupPending = false;
        await unlink(join(root, storageKey)).catch(error => { if (error.code !== 'ENOENT') cleanupPending = true; });
        return { data: { id, cleanupPending } };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2003', 'P2034'].includes(error.code)) {
          throw new ConflictException('Media is referenced or being changed');
        }
        throw error;
      }
    }
  }
  @Controller('public/media')
  class PublicMediaController {
    @Get(':id')
    async read(@Param('id') id: string, @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void }) {
      response.setHeader('Cache-Control', 'no-store');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new NotFoundException();
      const asset = await prisma.mediaAsset.findFirst({
        where: { id, hotel: { is: { active: true } } }, select: { hotelId: true, storageKey: true, mime: true },
      });
      if (!asset || asset.mime !== 'image/webp' || !/^[a-f0-9-]{36}\.webp$/.test(asset.storageKey)) throw new NotFoundException();
      const [roomImage, facility, cmsRows] = await Promise.all([
        prisma.roomImage.findFirst({ where: {
          hotelId: asset.hotelId, mediaId: id, roomId: null, roomTypeId: { not: null },
          roomType: { is: { hotelId: asset.hotelId, active: true, published: true } },
        }, select: { id: true } }),
        prisma.facility.findFirst({ where: { hotelId: asset.hotelId, mediaId: id, active: true, published: true }, select: { id: true } }),
        prisma.cmsRevision.findMany({ where: { hotelId: asset.hotelId, state: 'PUBLISHED' }, select: { structuredContent: true } }),
      ]);
      const cmsReference = cmsRows.some(row => !!row.structuredContent && typeof row.structuredContent === 'object' &&
        !Array.isArray(row.structuredContent) && row.structuredContent.imageId === id);
      if (!roomImage && !facility && !cmsReference) throw new NotFoundException();
      const path = join(root, asset.storageKey);
      const file = await stat(path).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!file?.isFile()) throw new NotFoundException();
      response.setHeader('Cache-Control', 'public, max-age=3600, immutable');
      return new StreamableFile(createReadStream(path), { type: 'image/webp', length: file.size, disposition: 'inline' });
    }
  }
  return [MediaController, PublicMediaController];
}
