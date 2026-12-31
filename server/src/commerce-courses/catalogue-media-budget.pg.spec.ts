import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PortalProjectionService } from './portal-projection.service';
import { captureVersionSnapshot } from './version-snapshot';

const url = process.env.DATABASE_URL;
if (!url && process.env.CI === 'true') throw new Error('DATABASE_URL is required');

// Measure results delivered to the application, including raw SQL, joins and
// nested values. These bytes are a growth proxy, not PG wire or scan counts.
function observe(db: PrismaService) {
  const fresh = () => ({ started: 0, rows: 0, results: [] as string[] });
  let active: ReturnType<typeof fresh> | undefined;
  const client = db.$extends({
    query: {
      async $allOperations({ args, query }) {
        const window = active;
        if (window) window.started++;
        const result = await query(args);
        if (window) {
          window.rows += Array.isArray(result) ? result.length : Number(result != null);
          window.results.push(JSON.stringify(result, (_, value) =>
            typeof value === 'bigint' ? value.toString() : value,
          ));
        }
        return result;
      },
    },
  });
  async function sample<T>(read: () => Promise<T>) {
    const window = fresh();
    active = window;
    try {
      const value = await read();
      expect(window.started).toBeGreaterThan(0);
      expect(window.results).toHaveLength(window.started);
      const payload = window.results.sort().join('\n');
      return { value, payload, rows: window.rows, bytes: Buffer.byteLength(payload) };
    } finally {
      active = undefined;
    }
  }
  return { client, sample };
}

(url ? describe : describe.skip)('published catalogue media budget', () => {
  const db = new PrismaService({ datasourceUrl: url });
  afterAll(() => db.$disconnect());

  it('returns the correct cover without loading unrelated assets of the same course', async () => {
    const { client, sample } = observe(db);
    const rollback = new Error('discard isolated fixture');
    try {
      await client.$transaction(async (transaction) => {
        // The service and fixture must see the same uncommitted data.
        const tx = transaction as unknown as Prisma.TransactionClient;
        const id = randomUUID();
        const title = 'Catalogue ' + id;
        const coverId = randomUUID();
        const asset = (key: string) => ({
          id: key, courseId: id, kind: 'IMAGE' as const, storageKey: key + '.jpg',
          originalName: 'cover.jpg', extension: 'jpg', mimeType: 'image/jpeg', size: 1,
        });
        await tx.commerceCourse.create({ data: {
          id, code: id, slug: id, learningMode: 'TEXT_ONLY', learningLanguages: ['en-GB'],
          liveStatus: 'ONLINE', localizations: { create: { language: 'en-GB', title } },
        } });
        await tx.courseMediaAsset.create({ data: asset(coverId) });
        await tx.commerceCourse.update({ where: { id }, data: { coverAssetId: coverId } });
        const snapshot = await captureVersionSnapshot(tx, id);
        const version = await tx.courseVersion.create({ data: {
          courseId: id, versionNo: 1, snapshotData: snapshot as unknown as Prisma.InputJsonValue,
        } });
        // Clearing the draft cover must not change the published snapshot.
        await tx.commerceCourse.update({
          where: { id }, data: { liveVersionId: version.id, coverAssetId: null },
        });

        // A blind observer must fail, even if the service changes query API.
        const nonce = randomUUID();
        const probe = await sample(async () => {
          await tx.$queryRaw`SELECT ${nonce}::text AS marker`;
          await tx.courseMediaAsset.findUniqueOrThrow({
            where: { id: coverId }, select: { storageKey: true },
          });
        });
        expect(probe.payload).toContain(nonce);
        expect(probe.payload).toContain(asset(coverId).storageKey);

        const read = async (coverUrl: string | null) => {
          const service = new PortalProjectionService(tx as PrismaService);
          const result = await sample(() =>
            service.listCourseSnapshot(1, { afterId: id.slice(0, -1) }),
          );
          expect(result.value).toMatchObject({
            completeness: 'complete', unavailableIds: [],
            courses: [{ id, title, publishedVersionId: version.id, coverUrl }],
          });
          expect(result.payload).toContain(id);
          return result;
        };
        const url = '/api/portal/v1/media/' + id + '/cover';
        const base = await read(url);
        await tx.courseMediaAsset.createMany({
          data: Array.from({ length: 100 }, () => asset(randomUUID())),
        });
        expect(await tx.courseMediaAsset.count({ where: { courseId: id } })).toBe(101);
        const expanded = await read(url);
        expect(expanded.value).toEqual(base.value);
        expect(expanded.rows).toBeLessThanOrEqual(base.rows);
        // Allow small metadata variation, not an embedded array of 100 asset IDs.
        expect(expanded.bytes).toBeLessThanOrEqual(base.bytes + 256);

        // Keep the page and version identical, remove just the referenced file.
        // The observed data must change too, even for JOIN or EXISTS projections.
        await tx.courseMediaAsset.delete({ where: { id: coverId } });
        const missing = await read(null);
        expect(missing.payload).not.toEqual(expanded.payload);
        throw rollback;
      }, { timeout: 15000 });
    } catch (error) {
      if (error !== rollback) throw error;
    }
  }, 20000);
});
