import type { PoolClient } from 'pg';
import { pool } from '../lib/db';

/** PRD §11.3：禁止写入明文密码、会话密钥与原始令牌。 */
export type AuditEventInput = {
  eventName: string;
  actorEmployeeId: string | null;
  targetEmployeeId: string | null;
  action: string;
  oldValue?: string | null;
  newValue?: string | null;
  result: 'SUCCESS' | 'FAILURE' | 'DENIED';
  ipAddress?: string | null;
  requestId?: string | null;
};

export async function recordAuditEvent(
  event: AuditEventInput,
  client?: PoolClient,
): Promise<void> {
  await (client ?? pool()).query(
    `INSERT INTO audit_events
       (event_name, actor_employee_id, target_employee_id, action,
        old_value, new_value, result, ip_address, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      event.eventName,
      event.actorEmployeeId,
      event.targetEmployeeId,
      event.action,
      event.oldValue ?? null,
      event.newValue ?? null,
      event.result,
      event.ipAddress ?? null,
      event.requestId ?? null,
    ],
  );
}

/** 审计失败不应让主流程失败（例如目标员工已被并发删除）。 */
export async function tryRecordAuditEvent(
  event: AuditEventInput,
  client?: PoolClient,
): Promise<void> {
  if (client) await client.query('SAVEPOINT audit_event');
  try {
    await recordAuditEvent(event, client);
  } catch {
    // 保留审计不可写时的业务提交，并恢复事务以便继续。
    if (client) await client.query('ROLLBACK TO SAVEPOINT audit_event');
  }
  if (client) await client.query('RELEASE SAVEPOINT audit_event');
}
