import 'reflect-metadata';
import { config } from 'dotenv';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createAuthControllers } from './auth';
import { createCatalogController } from './catalog';
import { createAvailabilityController } from './availability';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from './generated/prisma/client';

config();

async function bootstrap() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');

  const databaseUrl = new URL(url);
  if (!databaseUrl.searchParams.has('acquireTimeout')) {
    databaseUrl.searchParams.set('acquireTimeout', '5000');
  }
  const prisma = new PrismaClient({ adapter: new PrismaMariaDb(databaseUrl.toString()) });

  @Controller('health')
  class HealthController {
    @Get()
    async check(@Res({ passthrough: true }) response: { status(code: number): void }) {
      try {
        await prisma.$queryRaw`SELECT 1`;
        return { data: { status: 'ok' } };
      } catch {
        response.status(503);
        return { error: { code: 'DATABASE_UNAVAILABLE', message: 'Database unavailable' } };
      }
    }
  }

  const authControllers = await createAuthControllers(prisma);
  @Module({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
    providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    controllers: [HealthController, ...authControllers, createCatalogController(prisma), createAvailabilityController(prisma)],
  })
  class AppModule {
    async onApplicationShutdown() {
      await prisma.$disconnect();
    }
  }

  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1');
  await app.listen(Number(process.env.PORT ?? 3000), '127.0.0.1');
}

void bootstrap().catch(() => {
  console.error('Velora API could not start. Check local configuration and port.');
  process.exitCode = 1;
});
