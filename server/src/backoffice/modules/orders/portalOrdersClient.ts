import { HttpException, Injectable } from '@nestjs/common';

const portalProblems = {
  invalid_input: { status: 400, code: 'ORDER_INVALID_INPUT' },
  order_not_found: { status: 404, code: 'ORDER_NOT_FOUND' },
  order_not_paid: { status: 409, code: 'ORDER_NOT_PAID' },
  access_unresolved: { status: 409, code: 'ORDER_ACCESS_UNRESOLVED' },
  refund_changed: { status: 409, code: 'ORDER_REFUND_CHANGED' },
  refund_unverified: { status: 409, code: 'ORDER_REFUND_UNVERIFIED' },
  refund_review: { status: 409, code: 'ORDER_REFUND_REVIEW' },
  refund_in_progress: { status: 409, code: 'ORDER_REFUND_IN_PROGRESS' },
  refund_incomplete: { status: 503, code: 'ORDER_REFUND_INCOMPLETE' },
  refund_unavailable: { status: 503, code: 'ORDER_REFUND_UNAVAILABLE' },
  receipt_unavailable: { status: 404, code: 'ORDER_RECEIPT_UNAVAILABLE' },
  integration_disabled: { status: 503, code: 'ORDERS_NOT_CONNECTED' },
  invalid_token: { status: 503, code: 'ORDERS_NOT_CONNECTED' },
} as const;

function ordersError(status: number, code: string) {
  return new HttpException({ code, message: code }, status);
}

@Injectable()
export class PortalOrdersClient {
  async request(
    path: string,
    operatorId?: string,
    revision?: string,
  ): Promise<Record<string, unknown>> {
    const origin =
      process.env.PORTAL_ORDERS_BASE_URL?.trim() ||
      process.env.PORTAL_STUDENTS_BASE_URL?.trim() ||
      process.env.PORTAL_HELPDESK_BASE_URL?.trim();
    const token = process.env.PORTAL_ORDERS_TOKEN?.trim();
    const base = origin && URL.canParse(origin) ? new URL(origin) : null;
    if (!base || !['http:', 'https:'].includes(base.protocol) || !token) {
      throw ordersError(503, 'ORDERS_NOT_CONNECTED');
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    };
    if (operatorId) headers['content-type'] = 'application/json';
    let response: Response;
    let body: Record<string, unknown>;
    try {
      response = await fetch(`${base.origin}/api/integration/orders${path}`, {
        method: operatorId ? 'POST' : 'GET',
        headers,
        body: operatorId ? JSON.stringify({ operatorId, revision }) : undefined,
        signal: AbortSignal.timeout(operatorId ? 25000 : 8000),
        redirect: 'error',
      });
      const parsed: unknown = await response.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Unexpected Portal order response');
      }
      body = parsed as Record<string, unknown>;
    } catch (error) {
      throw ordersError(
        error instanceof Error && error.name === 'TimeoutError' ? 504 : 502,
        'ORDERS_UNAVAILABLE',
      );
    }
    if (response.ok) return body;
    const code = body.code;
    if (typeof code === 'string' && Object.hasOwn(portalProblems, code)) {
      const problem = portalProblems[code as keyof typeof portalProblems];
      throw ordersError(problem.status, problem.code);
    }
    throw ordersError(502, 'ORDERS_UNAVAILABLE');
  }
}
