import { Global, Module, type DynamicModule } from '@nestjs/common';
import { ALL_ROLES, type AppRole } from '../app-roles';
import { closePool } from '../backoffice/lib/db';
import { prismaOptions } from './connection-budget';
import { PrismaService } from './prisma.service';

const ROLES = Symbol('Prisma serving roles');

/**
 * 全局 Prisma 模块（开发文档 §7 Phase 2 第 3 项）。
 * @Global() 导出 PrismaService，业务模块无需重复 import 即可注入单例。
 */
@Global()
@Module({
  providers: [
    {
      provide: PrismaService,
      inject: [{ token: ROLES, optional: true }],
      useFactory: (roles: readonly AppRole[] = ALL_ROLES) =>
        new PrismaService(prismaOptions(process.env, roles)),
    },
  ],
  exports: [PrismaService],
})
export class PrismaModule {
  static forRoles(roles: readonly AppRole[]): DynamicModule {
    // Agent-only deployments use the evaluation pool without loading
    // BackofficeModule, which normally owns its shutdown hook.
    const agentOnly = roles.includes('agent') && !roles.includes('admin');
    return {
      module: PrismaModule,
      providers: [
        { provide: ROLES, useValue: roles },
        ...(agentOnly ? [{ provide: Symbol('Agent pool'), useValue: { onApplicationShutdown: closePool } }] : []),
      ],
    };
  }
}
