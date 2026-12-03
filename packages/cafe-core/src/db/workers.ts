import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { createClient, type InStatement, type ResultSet } from '@libsql/client/http';
import type { db as nodeDatabase } from './index.ts';
import { createSqliteDatabase, sqliteSchema } from './sqlite.ts';
import { cafeConfig } from '../config/cafe.ts';

const context = new AsyncLocalStorage<{ client: ReturnType<typeof createClient>; database: typeof nodeDatabase }>();
const schemaVersion = createHash('sha256').update(JSON.stringify(sqliteSchema())).digest('hex');

export const db = new Proxy({} as typeof nodeDatabase, {
  get(_target, key) {
    const database = context.getStore()?.database;
    if (!database) throw new Error('Cafe database used outside a Worker request');
    const value = Reflect.get(database, key, database);
    return typeof value === 'function' ? value.bind(database) : value;
  },
});

// The snapshot issues its selects in parallel. Send a read-only libSQL batch per
// group so the snapshot and the command preceding it fit the Free subrequest budget.
function batchReads(client: ReturnType<typeof createClient>) {
  type Read = { query: InStatement; resolve: (result: ResultSet) => void; reject: (error: Error) => void };
  let pending: Read[] = [];
  async function flush() {
    const reads = pending;
    pending = [];
    try {
      const results = reads.length === 1
        ? [await client.execute(reads[0].query)]
        : await client.batch(reads.map(({ query }) => query), 'read');
      reads.forEach(({ resolve }, index) => resolve(results[index]));
    } catch {
      for (const { reject } of reads) reject(new Error('Cafe database read failed'));
    }
  }
  return (query: { sql: string; args: unknown[] }) => {
    const statement = query as InStatement;
    if (!/^\s*select\b/i.test(query.sql)) return client.execute(statement);
    return new Promise<ResultSet>((resolve, reject) => {
      if (!pending.length) queueMicrotask(() => void flush());
      pending.push({ query: statement, resolve, reject });
    });
  };
}

export async function withWorkerDatabase<T>(handler: () => Promise<T>): Promise<T> {
  const { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN } = process.env;
  if (!TURSO_DATABASE_URL?.startsWith('libsql://') || !TURSO_AUTH_TOKEN) {
    throw new Error('Managed Cafe Turso credentials are missing');
  }
  const url = new URL(TURSO_DATABASE_URL.replace(/^libsql:/, 'https:'));
  if (!url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('Managed Cafe Turso URL is invalid');
  }
  const client = createClient({ url: url.href, authToken: TURSO_AUTH_TOKEN, concurrency: 4 });
  try {
    const database = createSqliteDatabase({
      execute: batchReads(client),
      transaction: (mode) => client.transaction(mode),
    }) as typeof nodeDatabase;
    return await context.run({ client, database }, handler);
  } finally {
    client.close();
  }
}

/** Validate the same ownership marker written by the managed CLI initializer. */
export async function verifyWorkerDatabaseOwner(): Promise<boolean> {
  const client = context.getStore()?.client;
  if (!client) throw new Error('Cafe database used outside a Worker request');
  const fields = ['project_id', 'organization_id', 'service_id', 'core_outlet_id', 'tenant_id', 'outlet_id', 'schema_version'];
  const { rows } = await client.execute('SELECT id, ' + fields.join(', ') + ' FROM tampiloka_cafe_owner LIMIT 2');
  const expected = [
    process.env.TAMPILOKA_PROJECT_ID, process.env.TAMPILOKA_ORG_ID,
    process.env.TAMPILOKA_SERVICE_INSTANCE_ID, process.env.TAMPILOKA_OUTLET_ID,
    `tenant_${cafeConfig.venue.tenantSlug}`, `outlet_${cafeConfig.venue.outletSlug}`, schemaVersion,
  ];
  return rows.length === 1 && rows[0].id === 1 && fields.every((field, index) => rows[0][field] === expected[index]);
}
