import 'reflect-metadata';
import { config } from 'dotenv';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createAuthControllers } from './auth';
import { createCatalogController } from './catalog';
import { createAvailabilityController } from './availability';
import { createDatabaseAdapter } from './db-adapter';
import { PrismaClient } from './generated/prisma/client';

config();

async function bootstrap() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');

  const prisma = new PrismaClient({ adapter: createDatabaseAdapter(new URL(url)) });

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
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
}

void bootstrap().catch(() => {
  console.error('Velora API could not start. Check local configuration and port.');
  process.exitCode = 1;
});
