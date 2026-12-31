import { HttpException, Injectable } from '@nestjs/common';

const portalProblems = {
  invalid_input: { status: 400, code: 'ORDER_INVALID_INPUT' },
  order_not_found: { status: 404, code: 'ORDER_NOT_FOUND' },
  order_not_paid: { status: 409, code: 'ORDER_NOT_PAID' },
  sync_conflict: { status: 409, code: 'ORDER_SYNC_CONFLICT' },
  sync_rate_limited: { status: 429, code: 'ORDER_SYNC_RATE_LIMITED' },
  orders_unavailable: { status: 503, code: 'ORDERS_UNAVAILABLE' },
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
    action?: 'accept_historical' | 'verify_refund',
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
        body: operatorId
          ? JSON.stringify({ operatorId, revision, action })
          : undefined,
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
    if (response.ok) {
      if (action) {
        const order = body.order;
        if (
          response.status !== 200 ||
          !order ||
          typeof order !== 'object' ||
          !('id' in order) ||
          order.id !== path.split('/')[1] ||
          (action === 'accept_historical'
            ? !('historicalPaymentAcceptedAt' in order) ||
              typeof order.historicalPaymentAcceptedAt !== 'string' ||
              !Number.isFinite(Date.parse(order.historicalPaymentAcceptedAt))
            : !('orderStatus' in order) || order.orderStatus !== 'refunded')
        ) {
          throw ordersError(502, 'ORDERS_UNAVAILABLE');
        }
      }
      if (
        operatorId &&
        path.endsWith('/sync') &&
        (response.status !== 202 ||
          (body.state !== 'queued' && body.state !== 'running'))
      ) {
        throw ordersError(502, 'ORDERS_UNAVAILABLE');
      }
      return body;
    }
    const code = body.code;
    if (typeof code === 'string' && Object.hasOwn(portalProblems, code)) {
      const problem = portalProblems[code as keyof typeof portalProblems];
      throw ordersError(problem.status, problem.code);
    }
    throw ordersError(502, 'ORDERS_UNAVAILABLE');
  }
}
