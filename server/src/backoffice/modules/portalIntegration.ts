import { Logger } from '@nestjs/common';

const TIMEOUT_MS = 8_000;

// Shared Portal endpoint. Keep the deployed variable names and read them on every request.
export type PortalIntegrationConfig = { baseUrl: string; token: string };

export function portalIntegrationConfig(): PortalIntegrationConfig | null {
  const rawBase = (
    process.env.PORTAL_STUDENTS_BASE_URL?.trim() ||
    process.env.PORTAL_HELPDESK_BASE_URL?.trim() ||
    ''
  ).trim();
  const token = (
    process.env.PORTAL_STUDENTS_TOKEN?.trim() ||
    process.env.PORTAL_HELPDESK_TOKEN?.trim() ||
    ''
  ).trim();
  if (rawBase === '' || token === '') return null;
  try {
    const url = new URL(rawBase);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return { baseUrl: rawBase.replace(/\/+$/, ''), token };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type TransportOptions = { fetchImpl?: typeof fetch; timeoutMs?: number; syncDigest?: string };

type ErrorPolicy = {
  disconnected(reason: 'configuration' | 'rejected'): Error;
  unavailable(status?: number): Error;
  responseFailure?(reason: 'timeout' | 'malformed'): Error;
  problem(code: string, detail: string | undefined, status: number): Error;
};

function timedOut(signal: AbortSignal, error: unknown) {
  const name = isRecord(error) ? error.name : undefined;
  return signal.aborted || name === 'TimeoutError' || name === 'AbortError';
}

export function portalTransport(
  errors: ErrorPolicy,
  options: TransportOptions = {},
) {
  const logger = new Logger('PortalIntegration');
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  async function send(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const config = portalIntegrationConfig();
    if (!config) throw errors.disconnected('configuration');
    const headers: Record<string, string> = {
      authorization: `Bearer ${config.token}`,
      accept: 'application/json, application/problem+json',
    };
    if (path === '/course-sync' && options.syncDigest)
      headers['X-LG-Sync-Digest'] = options.syncDigest;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(`${config.baseUrl}/api/integration${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        redirect: 'error',
      });
    } catch (error) {
      if (timedOut(signal, error)) {
        logger.warn(`Portal integration timed out after ${timeoutMs}ms`);
        throw errors.unavailable(504);
      }
      logger.warn('Portal integration is unreachable');
      throw errors.unavailable();
    }
    let parsed: unknown = null;
    try {
      const text = await response.text();
      parsed = text.trim() ? (JSON.parse(text) as unknown) : null;
    } catch (error) {
      // A timeout can also happen after headers. Preserve the legacy fallback
      // for consumers that do not distinguish body failures.
      if (errors.responseFailure && timedOut(signal, error)) {
        throw errors.responseFailure('timeout');
      }
    }
    if (!response.ok) {
      const code =
        isRecord(parsed) && typeof parsed.code === 'string' ? parsed.code : '';
      if (code === 'invalid_token' || code === 'integration_disabled') {
        logger.error(`Portal rejected the service token (${code})`);
        throw errors.disconnected('rejected');
      }
      const detail =
        isRecord(parsed) && typeof parsed.detail === 'string'
          ? parsed.detail.slice(0, 300)
          : undefined;
      throw errors.problem(code, detail, response.status);
    }
    if (!isRecord(parsed)) {
      throw errors.responseFailure?.('malformed') ?? errors.unavailable();
    }
    return parsed;
  }
  return send;
}
