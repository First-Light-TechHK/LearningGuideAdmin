import { Logger } from '@nestjs/common';
import { mkdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';

const logger = new Logger('ApplicationAssessmentService');
export async function recordAssessmentStep(event: Record<string, unknown>) {
  const time = new Date().toISOString();
  const line = JSON.stringify({ time, event: 'assessment_step', ...event });
  logger.log(line);
  if (process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test')
    return;
  try {
    const directory = join(process.cwd(), 'app-logs');
    await mkdir(directory, { recursive: true });
    await appendFile(
      join(directory, 'application-assessment-' + time.slice(0, 10) + '.log'),
      line + '\n',
      { mode: 0o600 },
    );
  } catch {
    logger.warn('ASSESSMENT_LOG_WRITE_FAILED');
  }
}
