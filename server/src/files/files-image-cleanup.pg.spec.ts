import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import type { CommerceCourseConfig } from '../commerce-courses/commerce.config';
import { CourseStorageService } from '../commerce-courses/storage.service';
import { PrismaService } from '../prisma/prisma.service';

const url = process.env.DATABASE_URL;
if (!url && process.env.CI === 'true')
  throw new Error('DATABASE_URL is required');
const describeDb = url ? describe : describe.skip;
const exec = promisify(execFile);

const worker = `
const { FilesService } = require('./src/files/files.service.ts');
const { CourseStorageService } = require('./src/commerce-courses/storage.service.ts');
const { PrismaService } = require('./src/prisma/prisma.service.ts');
const db = new PrismaService();
const [root, time] = process.argv.slice(1);
const storage = new CourseStorageService({ mediaRoot: root, packageStagingRoot: root });
const remove = storage.removeMedia.bind(storage);
const removed = [];
storage.removeMedia = async (key) => { await remove(key); removed.push(key); };
new FilesService(storage, db).cleanupUnreferencedImages(new Date(time))
  .then(() => console.log(JSON.stringify(removed)))
  .finally(() => db.$disconnect())
  .catch((error) => { console.error(error.message); process.exitCode = 1; });
`;

function image(n: number, courseId = 'course', createdAt = new Date('2025-01-01Z')) {
  const id = `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
  return { id, courseId, createdAt, storageKey: `knowledge-pages/${courseId}/${id}.png` };
}

const reference = (asset: ReturnType<typeof image>) =>
  `![fixture](/api/files/images/${asset.courseId}/${asset.id}.png)`;

describeDb('knowledge image cleanup across process restarts', () => {
  it('reaches later batches, reads current references and wraps without losing late arrivals', async () => {
    const base = new URL(url!);
    // The assertions measure correctness across processes, not cold startup latency.
    base.searchParams.set('connection_limit', '1');
    base.searchParams.set('connect_timeout', '90');
    const isolated = new URL(base);
    const template = base.searchParams.get('schema') ?? 'public';
    expect(template).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    const schema = 'image_cleanup_' + randomUUID().replaceAll('-', '');
    isolated.searchParams.set('schema', schema);
    const admin = new PrismaService({ datasourceUrl: base.toString() });
    const db = new PrismaService({ datasourceUrl: isolated.toString() });
    const directory = await mkdtemp(join(tmpdir(), 'knowledge-image-cleanup-'));
    const storage = new CourseStorageService({ mediaRoot: directory, packageStagingRoot: directory } as CommerceCourseConfig);
    const bytes = Buffer.from('synthetic image contents');
    const run = async (time: string) => {
      const { stdout } = await exec(process.execPath, [
        '--require', 'ts-node/register/transpile-only', '--eval', worker, directory, time,
      ], { env: { ...process.env, DATABASE_URL: isolated.toString() }, timeout: 120_000 });
      return JSON.parse(stdout.trim().split('\n').at(-1)!);
    };
    // Clone the migrated table definitions into a private schema, so other
    // suites and fixtures cannot influence the job's global candidate scan.
    try {
      await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      for (const table of ['Course', 'CommerceCourse', 'Page', 'Release', 'TutorTeachingCard', 'KnowledgeImageAsset', 'ReferencePreview', 'backoffice_settings'])
        await admin.$executeRawUnsafe(`CREATE TABLE "${schema}"."${table}" (LIKE "${template}"."${table}" INCLUDING ALL)`);

      // LIKE copies column definitions but not the reference triggers or FKs.
      // Install the same migration against the isolated copy.
      await db.$executeRawUnsafe('ALTER TABLE "KnowledgeImageAsset" DROP COLUMN IF EXISTS "objectKey"');
      const sql = await readFile(join(process.cwd(),
        'prisma/migrations/20261227145100_knowledge_image_references/migration.sql'), 'utf8');
      const setup = new Client({ connectionString: base.toString(), options: `-c search_path=${schema}` });
      await setup.connect();
      try {
        const { rows: [current] } = await setup.query<{ schema: string }>('SELECT current_schema() AS schema');
        expect(current?.schema).toBe(schema);
        await setup.query(sql);
      } finally {
        await setup.end();
      }

      await db.course.createMany({ data: [
        { id: 'course', title: 'Referenced workbook images' },
        { id: 'other', title: 'Archived folder', retiredSource: { source: 'fixture' } },
      ] });
      const retained = Array.from({ length: 200 }, (_, i) => image(i + 1));
      const orphan = image(201);
      const referencedLater = image(202);
      const archived = image(203, 'other');
      const maturesDuringScan = image(204, 'course', new Date('2025-01-03T01:00:00Z'));
      const recent = image(205, 'course', new Date('2025-01-03T23:00:00Z'));
      const originals = [...retained, orphan, referencedLater, archived, maturesDuringScan, recent];
      const add = async (assets: typeof originals) => {
        await db.knowledgeImageAsset.createMany({ data: assets });
        for (const asset of assets) await storage.putMedia(asset.storageKey, bytes);
      };
      await add(originals);
      const contentMd = retained.slice(0, 198).map(reference).join('\n');
      // Use the copied column's enum default in the migrated template schema.
      await db.$executeRaw`INSERT INTO "Page" ("id","courseId","title","contentMd","sortOrder")
        VALUES ('page','course','Current page',${contentMd},0)`;
      await db.release.create({ data: { courseId: 'course', versionTag: 'older', revisionNotes: 'fixture',
        snapshotData: { pages: [{ contentMd: reference(retained[198]) }] } } });
      await db.tutorTeachingCard.create({ data: { courseId: 'course', draft: {},
        approved: { refObjects: [{ kind: 'image', value: retained[199].id + '.png' }] } } });

      expect(await run('2025-01-04T00:00:00Z')).toEqual([]);
      expect(await db.knowledgeImageAsset.count()).toBe(originals.length);
      const behind = image(0, 'course', new Date('2024-12-31Z'));
      await add([behind]);
      const editedPage = contentMd + '\n' + reference(referencedLater);
      await db.page.update({ where: { id: 'page' }, data: { contentMd: editedPage }, select: { id: true } });

      expect(await run('2025-01-04T02:00:00Z')).toEqual([orphan.storageKey]);
      expect(await storage.hasMedia(orphan.storageKey)).toBe(false);
      expect(await db.knowledgeImageAsset.findUnique({ where: { id: orphan.id } })).toBeNull();
      expect(await storage.getMedia(behind.storageKey)).toEqual(bytes);
      expect(await storage.getMedia(maturesDuringScan.storageKey)).toEqual(bytes);

      expect(await run('2025-01-04T02:00:00Z')).toEqual([behind.storageKey]);
      expect(await run('2025-01-04T02:00:00Z')).toEqual([maturesDuringScan.storageKey]);
      const survivors = [...retained, referencedLater, archived, recent];
      expect(await db.knowledgeImageAsset.findMany({ orderBy: { id: 'asc' },
        select: { id: true, courseId: true, createdAt: true, storageKey: true } })).toEqual(survivors);
      for (const asset of survivors) expect(await storage.getMedia(asset.storageKey)).toEqual(bytes);
      for (const removed of [orphan, behind, maturesDuringScan]) expect(await storage.hasMedia(removed.storageKey)).toBe(false);
      expect((await db.page.findUniqueOrThrow({ where: { id: 'page' }, select: { contentMd: true } })).contentMd).toBe(editedPage);
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
      await rm(directory, { recursive: true, force: true });
    }
  }, 600_000);
});
