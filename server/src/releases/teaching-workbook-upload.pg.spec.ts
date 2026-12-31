import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { PrismaService } from '../prisma/prisma.service';
import { FilesService } from '../files/files.service';
import type { CourseStorageService } from '../commerce-courses/storage.service';
import { TeachingCardsService } from './teaching-cards.service';
import {
  TeachingWorkbookUploadService,
  TEACHING_CHUNK_BYTES,
} from './teaching-workbook-upload.service';
import { TeachingWorkbookStore } from './teaching-workbook.store';
import { WorkbookCommitUnconfirmed } from './teaching-import-issues';
import { teachingWorkbookExample } from './teaching-import-files';

const url = process.env.RELEASE_WORKSPACE_TEST_DATABASE_URL;
const sleep = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}
(url ? describe : describe.skip)(
  'workbook uploads on interchangeable instances',
  () => {
    const writer = new PrismaService({ datasourceUrl: url });
    const reader = new PrismaService({ datasourceUrl: url });
    const employee = randomUUID();
    const objects = new Map<string, Buffer>();
    const clients: TeachingWorkbookUploadService[] = [];
    const courses: string[] = [];
    async function newCourse() {
      const course = await writer.course.create({
        data: { title: 'Swap ' + randomUUID() },
      });
      courses.push(course.id);
      return course.id;
    }
    function instance(db: PrismaService) {
      const storage = {
        stagingKey: (prefix: string, key: string) => prefix + '/' + key,
        async putStaging(k: string, b: Buffer, once?: boolean) {
          if (once && objects.has(k)) throw Error('overwritten');
          objects.set(k, Buffer.from(b));
        },
        async getStaging(k: string) {
          const b = objects.get(k);
          if (!b) throw Error('missing blob');
          return Buffer.from(b);
        },
        async removeStaging(k: string) {
          objects.delete(k);
        },
        async clearStagingPrefix(p: string) {
          for (const k of objects.keys())
            if (k.startsWith(p + '/')) objects.delete(k);
        },
        async putMedia(k: string, b: Buffer) {
          objects.set(k, Buffer.from(b));
        },
        async getMedia(k: string) {
          const b = objects.get(k);
          if (!b) throw Error('missing media');
          return Buffer.from(b);
        },
        async removeMedia(k: string) {
          objects.delete(k);
        },
      };
      const adapter = storage as unknown as CourseStorageService;
      const files = new FilesService(adapter, db);
      const records = new TeachingWorkbookStore(db);
      const cards = new TeachingCardsService(db, files);
      const api = new TeachingWorkbookUploadService(
        adapter,
        files,
        cards,
        records,
      );
      clients.push(api);
      return { storage, api, records, cards, files };
    }
    type Key = readonly [string, string, string];
    async function ready(api: TeachingWorkbookUploadService, key: Key) {
      for (let i = 0; i < 150; i++) {
        const result = await api.status(...key);
        if (result.state === 'ready') return result.review!;
        if (result.state === 'failed')
          throw Error(JSON.stringify(result.issues));
        await sleep();
      }
      throw Error('reader did not finish');
    }
    afterEach(async () => {
      for (const api of clients.splice(0)) await api.onModuleDestroy();
      jest.restoreAllMocks();
      for (const id of courses.splice(0)) {
        await writer.$executeRaw`DELETE FROM "TeachingWorkbookUpload" WHERE "courseId"=${id} AND "employeeId"=${employee}`;
        await writer.tutorTeachingCard.deleteMany({ where: { courseId: id } });
        await writer.knowledgeImageAsset.deleteMany({
          where: { courseId: id },
        });
        await writer.course.delete({ where: { id } });
      }
    });
    afterAll(async () => {
      await Promise.all([writer.$disconnect(), reader.$disconnect()]);
    });
    it('recovers a lost reader from both originals, rejects stale revisions and survives a lost commit reply', async () => {
      const course = await newCourse(),
        a = instance(writer),
        b = instance(reader);
      const zip = await JSZip.loadAsync(
        await teachingWorkbookExample(['image']),
      );
      zip.file(
        'docProps/scale.xml',
        '<padding>' + 'a'.repeat(TEACHING_CHUNK_BYTES) + '</padding>',
      );
      const bytes = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'STORE',
      });
      const { id, chunkSize } = await a.api.start(
        course,
        employee,
        'sheet.xlsx',
        bytes.length,
        ['image'],
      );
      const key = [course, employee, id] as const;
      expect(bytes.length).toBeGreaterThan(chunkSize);
      const head = bytes.subarray(0, chunkSize);
      await a.api.append(...key, 0, head);
      await expect(b.api.finish(...key)).rejects.toMatchObject({
        issues: [{ code: 'workbookChunkMissing' }],
      });
      await expect(b.api.status(course, randomUUID(), id)).rejects.toThrow();
      await expect(b.api.status(randomUUID(), employee, id)).rejects.toThrow();
      await expect(
        b.api.append(...key, 0, Buffer.alloc(chunkSize)),
      ).rejects.toThrow('TEACHING_SHEET_CHANGED');
      await expect(b.api.append(...key, 0, head)).resolves.toEqual({
        received: 1,
      });
      await b.api.append(...key, 1, bytes.subarray(chunkSize));
      const entered = gate(),
        release = gate(),
        get = a.storage.getStaging.bind(a.storage);
      jest.spyOn(a.storage, 'getStaging').mockImplementation(async (k) => {
        if (k.includes('/chunk/1/')) {
          entered.release();
          await release.wait;
        }
        return get(k);
      });
      await a.api.finish(...key);
      await entered.wait;
      try {
        const parts = await b.records.parts(id);
        expect(parts).toHaveLength(2);
        expect(
          Buffer.concat(parts.map((c) => objects.get(c.object)!)).equals(bytes),
        ).toBe(true);
        await reader.$executeRaw`UPDATE "TeachingWorkbookUpload" SET "leaseUntil"=now()-interval '1 second' WHERE id=${id}`;
        await b.api.resume();
        const first = await ready(b.api, key);
        expect(first.version).toBe(0);
        const image = await a.api.image(...key, 2);
        expect(image.bytes.length).toBeGreaterThan(0);
        const results = await Promise.allSettled([
          a.api.review(...key, {}, 0),
          b.api.review(...key, {}, 0),
        ]);
        expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      } finally {
        release.release();
      }
      await sleep();
      expect((await b.api.status(...key)).review?.version).toBe(1);
      const picks = [{ kind: 'image', row: 2 }];
      const original = b.cards.applyTransferWorkbook.bind(b.cards);
      const apply = () => b.api.apply(...key, picks, false, 1);
      const spy = jest.spyOn(b.cards, 'applyTransferWorkbook');
      spy.mockImplementationOnce(async (...args) => {
        const commit = args[7]!;
        args[7] = async (...ctx) => {
          await commit(...ctx);
          throw Error('rollback after writing receipt');
        };
        return original(...args);
      });
      await expect(apply()).rejects.toThrow();
      expect(
        await reader.tutorTeachingCard.count({ where: { courseId: course } }),
      ).toBe(0);
      expect((await a.api.status(...key)).state).toBe('ready');
      spy.mockImplementationOnce(async (...args) => {
        await original(...args);
        throw new WorkbookCommitUnconfirmed();
      });
      await expect(apply()).resolves.toEqual({ saved: 1 });
      expect((await a.api.status(...key)).saved).toBe(1);
      await expect(a.api.apply(...key, picks, false, 1)).resolves.toEqual({
        saved: 1,
      });
      await expect(a.api.apply(...key, picks, false, 0)).rejects.toThrow();
      expect(
        await reader.tutorTeachingCard.count({ where: { courseId: course } }),
      ).toBe(1);
      const [asset] = await reader.knowledgeImageAsset.findMany({
        where: { courseId: course },
      });
      expect(
        (await a.files.getImage(course, asset.storageKey.split('/').at(-1)!))
          ?.bytes.length,
      ).toBeGreaterThan(0);
      expect(
        [...objects.keys()].filter((k) =>
          k.startsWith('teaching-workbook-' + id + '/'),
        ),
      ).toEqual([]);
    }, 30000);
    it('fences late part writes, expired saves and canceled readers by ownership and generation', async () => {
      const course = await newCourse(),
        a = instance(writer),
        b = instance(reader);
      const bytes = await teachingWorkbookExample(['latex']);
      const { id } = await a.api.start(
        course,
        employee,
        'one.xlsx',
        bytes.length,
        ['latex'],
      );
      const key = [course, employee, id] as const;
      const entered = gate(),
        release = gate(),
        put = a.storage.putStaging.bind(a.storage);
      jest
        .spyOn(a.storage, 'putStaging')
        .mockImplementationOnce(async (k, b) => {
          entered.release();
          await release.wait;
          await put(k, b);
        });
      const late = a.api.append(...key, 0, bytes);
      await entered.wait;
      try {
        await expect(b.api.cancel(...key)).rejects.toThrow(
          'TEACHING_SHEET_CHANGED',
        );
        await reader.$executeRaw`UPDATE "TeachingWorkbookChunk" SET "writeUntil"=now()-interval '1 second' WHERE upload=${id}`;
        await b.api.append(...key, 0, bytes);
      } finally {
        release.release();
      }
      await expect(late).rejects.toThrow();
      await b.api.finish(...key);
      await ready(a.api, key);
      const current = await a.records.get({
        courseId: course,
        employeeId: employee,
        id,
      });
      const old = await a.records.change(current, { state: 'saving' });
      await expect(b.api.cancel(...key)).rejects.toThrow();
      await writer.$executeRaw`UPDATE "TeachingWorkbookUpload" SET "leaseUntil"=now()-interval '1 second' WHERE id=${id}`;
      await expect(b.api.status(...key)).resolves.toMatchObject({
        state: 'ready',
        saveUnconfirmed: true,
      });
      await expect(
        a.records.change(old, {
          state: 'saved',
          saved: 1,
          signature: 'a'.repeat(64),
        }),
      ).rejects.toThrow();
      await b.api.cancel(...key);
      await expect(a.api.append(...key, 0, bytes)).rejects.toThrow();
      await expect(a.api.status(...key)).rejects.toThrow();
      const next = await a.api.start(
        course,
        employee,
        'other.xlsx',
        bytes.length,
        ['latex'],
      );
      await a.api.append(course, employee, next.id, 0, bytes);
      await reader.$executeRaw`UPDATE "TeachingWorkbookUpload" SET "expiresAt"=now()-interval '1 second' WHERE id=${next.id}`;
      await expect(b.api.status(course, employee, next.id)).rejects.toThrow();
      await b.api.resume();
      expect(await a.records.parts(next.id)).toEqual([]);
    });
    it('rejects corrupt data without dropping the source and cleans a reader PUT that completes after cancel', async () => {
      const course = await newCourse(),
        a = instance(writer),
        b = instance(reader);
      const bytes = await teachingWorkbookExample(['image']);
      const start = async () => {
        const { id } = await a.api.start(
          course,
          employee,
          'picture.xlsx',
          bytes.length,
          ['image'],
        );
        const key = [course, employee, id] as const;
        await a.api.append(...key, 0, bytes);
        return key;
      };
      const broken = await start();
      const [part] = await b.records.parts(broken[2]);
      objects.set(part.object, Buffer.alloc(bytes.length));
      await b.api.finish(...broken);
      for (
        let i = 0;
        i < 60 && (await a.api.status(...broken)).state === 'reading';
        i++
      )
        await sleep();
      await expect(a.api.status(...broken)).resolves.toMatchObject({
        state: 'failed',
        issues: [{ code: 'workbookChunkInvalid' }],
      });
      expect(objects.has(part.object)).toBe(true);
      await b.api.cancel(...broken);
      const key = await start();
      const entered = gate(),
        release = gate();
      const put = a.storage.putStaging.bind(a.storage);
      jest
        .spyOn(a.storage, 'putStaging')
        .mockImplementationOnce(async (k, b) => {
          entered.release();
          await release.wait;
          await put(k, b);
        });
      await a.api.finish(...key);
      await entered.wait;
      try {
        await b.api.cancel(...key);
      } finally {
        release.release();
      }
      const remove = jest.spyOn(a.storage, 'removeStaging');
      for (let i = 0; i < 60 && !remove.mock.calls.length; i++) await sleep();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(
        [...objects.keys()].some((k) =>
          k.startsWith('teaching-workbook-' + key[2] + '/'),
        ),
      ).toBe(false);
      await expect(a.api.status(...key)).rejects.toThrow();
    });
    it.each(['recover', 'cancel', 'replace', 'reject'])(
      'drains a claim during shutdown without losing or reviving a workbook (%s)',
      async (action) => {
        const course = await newCourse();
        const a = instance(writer),
          b = instance(reader);
        const bytes = await teachingWorkbookExample(['latex']);
        const { id } = await a.api.start(
          course,
          employee,
          'next.xlsx',
          bytes.length,
          ['latex'],
        );
        const key = [course, employee, id] as const;
        await a.api.append(...key, 0, bytes);
        const claim = a.records.claim.bind(a.records);
        const entered = gate(),
          pending = gate();
        const order: string[] = [];
        jest
          .spyOn(a.records, 'claim')
          .mockResolvedValueOnce(undefined)
          .mockImplementationOnce(async () => {
            const row = action === 'reject' ? undefined : await claim();
            entered.release();
            await pending.wait;
            order.push('claim');
            if (action === 'reject') throw Error('claim unavailable');
            return row;
          });
        await expect(a.api.finish(...key)).resolves.toEqual({
          state: 'waiting',
        });
        const started = jest.spyOn(a.storage, 'getStaging');
        const recovery = a.api.resume();
        await entered.wait;
        const stopping = a.api
          .onModuleDestroy()
          .then(() => order.push('shutdown'));
        const state = async () => {
          const [row] =
            (await reader.$queryRaw`SELECT state,revision,"readAttempts",
            "leaseUntil" IS NULL AS released FROM "TeachingWorkbookUpload" WHERE id=${id}`) as object[];
          return row;
        };
        let other;
        try {
          if (action === 'cancel') await b.api.cancel(...key);
          if (action === 'replace') {
            await reader.$executeRaw`UPDATE "TeachingWorkbookUpload"
              SET "leaseUntil"=now()-interval '1 second' WHERE id=${id}`;
            await expect(b.records.claim()).resolves.toMatchObject({
              id,
              state: 'reading',
            });
          }
          other = await state();
        } finally {
          pending.release();
        }
        if (action === 'reject')
          await expect(recovery).rejects.toThrow('claim unavailable');
        else await recovery;
        await stopping;
        expect(order).toEqual(['claim', 'shutdown']);
        expect(started).not.toHaveBeenCalled();
        if (action === 'cancel' || action === 'replace') {
          expect(await state()).toEqual(other);
          if (action === 'replace') await b.api.cancel(...key);
          return;
        }
        expect(await state()).toMatchObject({
          state: 'waiting',
          readAttempts: 0,
          released: true,
        });
        const [part] = await b.records.parts(id);
        expect(objects.get(part.object)?.equals(bytes)).toBe(true);
        await b.api.resume();
        await ready(b.api, key);
        expect(await state()).toMatchObject({
          state: 'ready',
          readAttempts: 1,
        });
        await b.api.cancel(...key);
      },
    );

    it('stops retrying a persistently unavailable object after one reader takeover', async () => {
      const course = await newCourse(),
        a = instance(writer),
        b = instance(reader);
      const bytes = await teachingWorkbookExample(['latex']);
      const { id } = await a.api.start(
        course,
        employee,
        'snapshot.xlsx',
        bytes.length,
        ['latex'],
      );
      const key = [course, employee, id] as const;
      await a.api.append(...key, 0, bytes);
      const lost = jest
        .spyOn(a.storage, 'getStaging')
        .mockRejectedValueOnce(Error('store outage'));
      await a.api.finish(...key);
      for (let i = 0; i < 60 && !lost.mock.calls.length; i++) await sleep();
      expect(lost).toHaveBeenCalledTimes(1);
      await a.api.onModuleDestroy();
      await reader.$executeRaw`UPDATE "TeachingWorkbookUpload" SET "leaseUntil"=now()-interval '1 second' WHERE id=${id}`;
      jest
        .spyOn(b.storage, 'getStaging')
        .mockRejectedValueOnce(Error('store outage'));
      await b.api.resume();
      for (
        let i = 0;
        i < 60 && (await b.api.status(...key)).state === 'reading';
        i++
      )
        await sleep();
      await expect(b.api.status(...key)).resolves.toMatchObject({
        state: 'failed',
        issues: [{ code: 'workbookPreviewFailed' }],
      });
      const [part] = await b.records.parts(id);
      expect(objects.get(part.object)?.equals(bytes)).toBe(true);
      await b.api.cancel(...key);
    });
  },
);
