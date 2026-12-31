import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { portalIntegrationConfig } from '../backoffice/modules/portalIntegration';
import { acceptingWork } from '../common/runtime-lifecycle';
import { PrismaService } from '../prisma/prisma.service';
import { courseSyncSource, initializeCourseSync, relayCourseSync } from './course-sync';

@Injectable()
export class CourseSyncRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CourseSyncRelay.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private closed = false;

  constructor(private readonly db: PrismaService) {}

  async onModuleInit() {
    const source = courseSyncSource();
    if (!source) {
      // Legacy mode is safe only before this database has been enrolled.
      // Missing environment variables on a replacement instance must not
      // silently disable recovery while a delivery or restriction is pending.
      const [schema] = await this.db.$queryRaw<{ present: boolean }[]>
        `SELECT to_regclass('"CourseSyncSource"') IS NOT NULL AS present`;
      if (schema.present && (await this.db.$queryRaw<unknown[]>
        `SELECT 1 FROM "CourseSyncSource" WHERE singleton`).length)
        throw new Error('Configured course sync source is required by this database');
      return;
    }
    if (!portalIntegrationConfig()) throw new Error('Course sync requires Portal integration');
    await initializeCourseSync(this.db, source);
    const accepting = () => !this.closed && acceptingWork();
    const work = async () => {
      for (let i = 0; i < 16 && accepting(); i++) {
        if (!await relayCourseSync(this.db, source, accepting)) break;
      }
    };
    this.timer = setInterval(() => {
      if (!accepting() || this.running) return;
      this.running = work().catch(() => {
        this.logger.warn('Course sync work remains pending; retrying from the durable queue');
      }).finally(() => { this.running = undefined; });
    }, 2000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.closed = true;
    clearInterval(this.timer);
    await this.running;
  }
}
