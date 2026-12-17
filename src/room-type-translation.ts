import {
  BadRequestException, Body, Controller, ForbiddenException, Headers, HttpCode, Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

type Actor = { role: string; mustChangePassword: boolean };
type Access = { staff(header?: string): Promise<Actor>; assertOrigin(origin?: string): void };

function text(value: unknown, max: number, allowEmpty = false) {
  if (typeof value !== 'string' || value.trim().length > max || (!allowEmpty && !value.trim())) {
    throw new BadRequestException('Invalid translation text');
  }
  return value.trim();
}

function translateUrl() {
  const configured = process.env.LIBRETRANSLATE_URL?.trim() ||
    (process.env.NODE_ENV === 'production' ? '' : 'http://127.0.0.1:5000');
  if (!configured) throw new ServiceUnavailableException('Translation service unavailable');

  try {
    const url = new URL(configured);
    const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        (process.env.NODE_ENV === 'production' && !local && url.protocol !== 'https:')) {
      throw new Error('Invalid translation service URL');
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/translate`;
    return url;
  } catch {
    throw new ServiceUnavailableException('Translation service unavailable');
  }
}

async function translate(texts: string[]) {
  const url = translateUrl();
  const apiKey = process.env.LIBRETRANSLATE_API_KEY?.trim();
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ q: texts, source: 'id', target: 'en', format: 'text', ...(apiKey ? { api_key: apiKey } : {}) }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    });
  } catch {
    throw new ServiceUnavailableException('Translation service unavailable');
  }
  if (!response.ok) throw new ServiceUnavailableException('Translation service unavailable');

  const body = await response.json().catch(() => null) as { translatedText?: unknown } | null;
  const translated = body?.translatedText;
  if (typeof translated === 'string' && texts.length === 1) return [translated];
  if (Array.isArray(translated) && translated.length === texts.length && translated.every(value => typeof value === 'string')) {
    return translated as string[];
  }
  throw new ServiceUnavailableException('Translation service returned an invalid response');
}

export function createRoomTypeTranslationController(access: Access) {
  @Controller('room-types')
  class RoomTypeTranslationController {
    @Post('translate-texts')
    @HttpCode(200)
    @Throttle({ default: { limit: 10, ttl: 60_000 } })
    async translateTexts(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const user = await access.staff(cookie);
      if (user.role !== 'ADMIN' || user.mustChangePassword) throw new ForbiddenException();
      if (!Array.isArray(body) || body.length < 1 || body.length > 3) {
        throw new BadRequestException('Invalid translation fields');
      }
      return { data: await translate(body.map(value => text(value, 5000))) };
    }

    @Post('translate')
    @HttpCode(200)
    @Throttle({ default: { limit: 10, ttl: 60_000 } })
    async translate(@Headers('cookie') cookie: string, @Headers('origin') origin: string, @Body() body: unknown) {
      access.assertOrigin(origin);
      const user = await access.staff(cookie);
      if (user.role !== 'ADMIN' || user.mustChangePassword) throw new ForbiddenException();

      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => !['nameId', 'descriptionId'].includes(key))) {
        throw new BadRequestException('Invalid translation fields');
      }
      const input = body as Record<string, unknown>;
      const nameId = text(input.nameId, 120);
      const descriptionId = text(input.descriptionId ?? '', 5000, true);
      const source = [nameId, descriptionId].filter(Boolean);
      const result = await translate(source);
      let index = 0;
      return { data: { nameEn: result[index++], descriptionEn: descriptionId ? result[index] : '' } };
    }
  }
  return RoomTypeTranslationController;
}
