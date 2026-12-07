import { authorizeKnowledgeCourseRequest } from './course-access';
import type { PrismaService } from './prisma.service';

describe('access to an inactive knowledge course', () => {
  const archived = { commerceCourse: { archivedAt: new Date() } };
  const findUnique = jest.fn().mockResolvedValue(archived);
  const db = {
    course: { findUnique },
    page: { findUnique: jest.fn().mockResolvedValue({ course: archived }) },
    release: { findUnique: jest.fn().mockResolvedValue({ course: archived }) },
  } as unknown as PrismaService;

  it.each([
    ['PUT', '/api/pages/p1', undefined],
    ['GET', '/api/releases/r1', undefined],
    ['GET', '/api/Pages/%70%31', undefined],
    ['POST', '/api/courses/k1/release', undefined],
    ['POST', '/api/ai/chat-stream', { courseId: 'k1' }],
    ['POST', '/api/courses/k1/knowledge-migration/apply', {}],
  ])('rejects %s %s', async (method, path, body) => {
    await expect(
      authorizeKnowledgeCourseRequest(db, method, path, body),
    ).rejects.toMatchObject({
      response: { code: 'KNOWLEDGE_COURSE_INACTIVE' },
    });
  });

  it.each([
    '/api/releases/r1/package',
    '/api/releases/r1/export',
    '/api/courses/k1/releases',
    '/api/courses/k1/knowledge-draft-package',
  ])('allows metadata and download route %s', async (path) => {
    await expect(
      authorizeKnowledgeCourseRequest(db, 'GET', path, undefined),
    ).resolves.toBeUndefined();
  });
});
