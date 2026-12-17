import { CourseAuthoringService } from './course-authoring.service';

describe('write a lesson video list', () => {
  it('rejects stale list revisions inside the course lock before writing', async () => {
    const deleteMany = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{
        id: 'course', revision: 1, revisionBy: null, defaultContentLanguage: 'en-GB',
      }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      lesson: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'lesson', code: 'L001', localizations: [],
          learningPoints: [], exhibits: [], triggers: [],
        }),
      },
      lessonVideoSegment: { deleteMany },
    };
    const prisma = { $transaction: jest.fn((work: (value: typeof tx) => unknown) => work(tx)) };
    const service = new CourseAuthoringService(prisma as never, {} as never, {} as never);
    const write = Reflect.get(service, 'setLessonVideoSegments');
    await expect(Promise.resolve().then(() => write.call(service, 'course', 'lesson', {
      language: 'en-GB', expectedVideoRevision: 'old-list', segments: [],
    }))).rejects.toMatchObject({ response: { code: 'LESSON_VIDEO_STALE' } });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
