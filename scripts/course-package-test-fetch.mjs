import { writeFile } from 'node:fs/promises';

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.endsWith('/api/backoffice/courses/C001/export') && init.method === 'POST') {
    const body = JSON.parse(init.body ?? '{}');
    await writeFile(process.env.COURSE_PACKAGE_CAPTURE, JSON.stringify(body));
    if (body.version !== 'live') {
      return new Response(JSON.stringify({ error: { code: 'VALIDATION_ERROR' } }), { status: 400 });
    }
    return new Response(JSON.stringify({ ok: true, data: { jobId: 'job-1' } }), { status: 202 });
  }
  if (url.endsWith('/api/backoffice/courses/export/job-1')) {
    return new Response(JSON.stringify({ ok: true, data: { status: 'READY', progress: 100 } }));
  }
  if (url.endsWith('/api/backoffice/courses/export/job-1/download')) {
    return new Response('course-package');
  }
  if (url.endsWith('/api/backoffice/courses/import') && init.method === 'POST') {
    await writeFile(process.env.COURSE_PACKAGE_IMPORT_CAPTURE, 'upload');
    return new Response(JSON.stringify({ ok: true, data: { jobId: 'import-1', status: 'READY', report: { errors: [], warnings: [] } } }));
  }
  return new Response('', { status: 404 });
};
