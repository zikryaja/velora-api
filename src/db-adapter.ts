import { PrismaMariaDb } from '@prisma/adapter-mariadb';

export function createDatabaseAdapter(url: URL, acquireTimeout = 5000) {
  return new PrismaMariaDb({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    acquireTimeout,
    // MySQL's caching_sha2_password needs the server key on local non-TLS connections.
    // Keep key retrieval confined to loopback development databases.
    allowPublicKeyRetrieval: ['127.0.0.1', 'localhost', '::1'].includes(url.hostname),
  });
}
