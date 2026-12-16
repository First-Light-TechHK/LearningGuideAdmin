import { Document, ImageRun, Packer, Paragraph } from 'docx';
import { CourseAuthoringService } from './course-authoring.service';

async function wordWithPictures() {
  const image = (data: string) => new Paragraph({
    children: [new ImageRun({ type: 'png', data: Buffer.from(data), transformation: { width: 4, height: 3 } })],
  });
  const doc = new Document({ sections: [{ children: [
    new Paragraph('before'), image('one'), new Paragraph('middle'), image('two'), image('one'), new Paragraph('after'),
  ] }] });
  return { originalname: 'lesson.docx', buffer: await Packer.toBuffer(doc) };
}

function setup() {
  const remove = jest.fn().mockResolvedValue(undefined);
  const storage = { mediaKey: (course: string, id: string) => course + '/' + id, removeMedia: remove };
  const deleteRow = jest.fn().mockResolvedValue(undefined);
  const service = new CourseAuthoringService(
    { courseMediaAsset: { delete: deleteRow } } as never, storage as never, {} as never,
  );
  const upload = jest.spyOn(service, 'uploadMedia').mockImplementation(async (_course, file) => ({
    id: file!.buffer.toString(), extension: 'png',
  } as Awaited<ReturnType<CourseAuthoringService['uploadMedia']>>));
  return { remove, deleteRow, service, upload };
}

it('imports embedded images in place using the course media service without inventing exhibit links', async () => {
  const { service, upload } = setup();
  const { html } = await service.parseDocx(await wordWithPictures(), 'course');
  expect(html).toMatch(/before.*media\/one.*middle.*media\/two.*media\/one.*after/);
  expect(html).not.toMatch(/data-exhibit|data:image/);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload).toHaveBeenCalledWith('course', expect.objectContaining({ mimetype: 'image/png' }), 'IMAGE');
});

it('reports a failed image and cleans up the imported files rather than replacing the draft with partial text', async () => {
  const { service, upload, remove, deleteRow } = setup();
  upload.mockImplementation(async (_course, file) => {
    if (file!.buffer.toString() === 'two') throw new Error('upload failed');
    return { id: 'one', extension: 'png' } as Awaited<ReturnType<CourseAuthoringService['uploadMedia']>>;
  });
  await expect(service.parseDocx(await wordWithPictures(), 'course'))
    .rejects.toMatchObject({ response: { code: 'DOCX_IMAGE_FAILED' } });
  expect(deleteRow).toHaveBeenCalledWith({ where: { id: 'one' } });
  expect(remove).toHaveBeenCalledWith('course/one');
});
