import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuthControllers } from '../src/auth';
import { createUsersController } from '../src/users';

test('staff support requests stay within the account hotel and do not reveal account existence', async () => {
  process.env.JWT_SECRET = 'test-only-secret-at-least-32-bytes-long';
  process.env.APP_ORIGIN = 'http://localhost:5173';
  const notifications: { hotelId: string; recipientId: string; type: string; entityRef: string }[] = [];
  const lookups: unknown[] = [];
  const adminQueries: unknown[] = [];
  const tx = {
    user: { findMany: async (query: unknown) => { adminQueries.push(query); return [{ id: 'admin-1' }]; } },
    notification: {
      findFirst: async () => notifications[0] ?? null,
      createMany: async ({ data }: { data: typeof notifications }) => { notifications.push(...data); },
    },
  };
  const prisma = {
    user: { findFirst: async (query: { where: { username?: string; email?: string } }) => {
      lookups.push(query);
      return query.where.username === 'staff-1' ? { id: 'staff-id', hotelId: 'hotel-1' } : null;
    } },
    $transaction: async (work: (client: typeof tx) => Promise<void>) => work(tx),
  };
  const controllers = await createAuthControllers(prisma as never);
  const Auth = controllers.find(controller => controller.name === 'AuthController') as unknown as
    new () => { requestSupport(origin: string, body: unknown): Promise<unknown> };
  const auth = new Auth();
  const known = await auth.requestSupport('http://localhost:5173', { identifier: ' Staff-1 ' });
  const unknown = await auth.requestSupport('http://localhost:5173', { identifier: 'unknown' });
  assert.deepEqual(known, unknown);
  assert.deepEqual(notifications, [{ hotelId: 'hotel-1', recipientId: 'admin-1', type: 'PASSWORD_RESET_REQUEST', entityRef: 'staff-id' }]);
  assert.deepEqual(adminQueries[0], { where: { hotelId: 'hotel-1', role: 'ADMIN', active: true, mustChangePassword: false, id: { not: 'staff-id' } }, select: { id: true } });
  await auth.requestSupport('http://localhost:5173', { identifier: 'staff-1' });
  assert.equal(notifications.length, 1);
  await assert.rejects(auth.requestSupport('https://other.example', { identifier: 'staff-1' }));
  await assert.rejects(auth.requestSupport('http://localhost:5173', { identifier: '' }));
  assert.equal(lookups.length, 3);
});

test('password request list requires an administrator', async () => {
  const Controller = createUsersController({} as never, {
    staff: async () => ({ id: 'staff-id', hotelId: 'hotel-1', role: 'RECEPTIONIST', mustChangePassword: false }),
    assertOrigin: () => {}, passwordHash: async () => '',
  } as never) as unknown as new () => { passwordRequests(cookie: string): Promise<unknown> };
  await assert.rejects(new Controller().passwordRequests(''));
});
