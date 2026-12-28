import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

export function uploadPolicy(config: ConfigService) {
  const setting = config.get<string>('ADMIN_MEDIA_UPLOAD_MODE')?.trim();
  // Preserve existing local defaults. Unknown non-empty modes fail closed.
  const mode =
    !setting || setting === 'open'
      ? 'open'
      : setting === 'drain'
        ? 'drain'
        : 'maintenance';
  return {
    protocol: 'pg-session-v2',
    mode,
    // commerceConfig defaults the staging bucket to the media bucket.
    // Only a configuration hint. It does not demonstrate S3 connectivity.
    sharedObjectsConfigured: Boolean(
      config.get<string>('COURSE_MEDIA_BUCKET')?.trim(),
    ),
  };
}

export function requireUploadAccess(config: ConfigService, intake = false) {
  const { mode } = uploadPolicy(config);
  if (mode === 'maintenance' || (intake && mode === 'drain'))
    throw new ServiceUnavailableException({
      code: 'UPLOAD_MAINTENANCE',
      message: 'Video upload is paused for maintenance. Try again later.',
    });
}
