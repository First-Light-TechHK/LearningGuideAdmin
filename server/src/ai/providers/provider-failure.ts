export type ProviderFailureCategory =
  | 'provider_policy'
  | 'provider_region_unavailable'
  | 'provider_auth'
  | 'provider_budget'
  | 'provider_forbidden'
  | 'provider_rate_limit'
  | 'provider_transient'
  | 'provider_other';

export function recoveryPolicy(category: ProviderFailureCategory) {
  switch (category) {
    case 'provider_region_unavailable':
    case 'provider_auth':
    case 'provider_budget':
    case 'provider_forbidden':
      return 'after_service_recovery';
    case 'provider_rate_limit':
    case 'provider_transient':
      return 'transient';
    case 'provider_policy':
    case 'provider_other':
      return 'never';
  }
}

export function categoryForStatus(status: number): ProviderFailureCategory {
  switch (status) {
    case 401:
      return 'provider_auth';
    case 402:
      return 'provider_budget';
    case 403:
      return 'provider_forbidden';
    case 429:
      return 'provider_rate_limit';
    case 408:
    case 500:
    case 502:
    case 503:
    case 504:
      return 'provider_transient';
    default:
      return 'provider_other';
  }
}

function text(value: unknown) {
  return typeof value === 'string' ? value.slice(0, 1024) : '';
}

// Only machine codes in a bounded, structured vendor envelope may tighten
// the decision. Never match a quoted prompt or free-form raw response.
function vendorPolicyCode(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 4096) return false;
  try {
    const payload = JSON.parse(raw) as {
      error?: {
        code?: unknown;
        type?: unknown;
        innererror?: { code?: unknown };
      };
      promptFeedback?: { blockReason?: unknown };
    } | null;
    return [
      payload?.error?.code,
      payload?.error?.type,
      payload?.error?.innererror?.code,
      payload?.promptFeedback?.blockReason,
    ].some((value) =>
      /^(?:content_filter|content_policy_violation|ResponsibleAIPolicyViolation|refusal|SAFETY|BLOCKLIST|PROHIBITED_CONTENT|SPII)$/i.test(
        text(value),
      ),
    );
  } catch {
    return false;
  }
}

// Inspect error fields in memory only. Never return the message, metadata.raw,
// user input or credentials. Policy refusals take priority over all retries.
export function providerFailure(status: number, error: unknown) {
  const fields = error as {
    code?: unknown;
    type?: unknown;
    message?: unknown;
    metadata?: Record<string, unknown>;
  } | null;
  const metadata = fields?.metadata;
  const code = fields?.code;
  const effectiveStatus =
    status === 200 &&
    (typeof code === 'number' || typeof code === 'string') &&
    /^[45]\d{2}$/.test(String(code))
      ? Number(code)
      : status;
  const kind = [
    code,
    fields?.type,
    metadata?.error_type,
    metadata?.limit_source,
    metadata?.provider_code,
  ]
    .map(text)
    .join(' ');
  const message = text(fields?.message) || text(error);
  const detail = kind + ' ' + message;
  let failureCategory = categoryForStatus(effectiveStatus);
  if (
    /content[ _-]?(?:filter|policy|moderation|block)|safety|moderation|guardrail(?![_ -](?:budget|rate))|refusal|prompt[ _-]?injection|prohibited[ _-]?content|policy[ _-]?(?:violation|block)/i.test(
      kind,
    ) ||
    /(?:request|model|prompt)(?: was)? refused|refused (?:the |this )?(?:request|prompt|to (?:generate|answer))|violates? (?:our |the )?(?:content |safety )?(?:polic|terms)/i.test(
      message,
    ) ||
    /moderation flag|content[_ ]filter|(?:guardrail|moderation|policy) (?:blocked|violation)|(?:blocked|flagged|rejected).{0,64}(?:guardrail(?! budget)|safety|moderation|policy|prompt injection)/i.test(
      message,
    ) ||
    vendorPolicyCode(metadata?.raw) ||
    Array.isArray(metadata?.reasons) ||
    Array.isArray(metadata?.moderation_reasons)
  ) {
    failureCategory = 'provider_policy';
  } else if (effectiveStatus === 403 || effectiveStatus === 200) {
    if (
      /not available in (?:your|this) (?:country|region|location)|(?:region|country|location)(?: is)? (?:not supported|unavailable)|region[_-]unavailable/i.test(
        detail,
      )
    )
      failureCategory = 'provider_region_unavailable';
    else if (
      /budget|insufficient[ _-]?(?:credits?|balance)|out of credits/i.test(
        detail,
      )
    )
      failureCategory = 'provider_budget';
    else if (
      /permission_denied|invalid[ _-]?api[ _-]?key|insufficient permissions/i.test(
        detail,
      )
    )
      failureCategory = 'provider_auth';
    else if (effectiveStatus === 200) failureCategory = 'provider_transient';
  }
  return { effectiveStatus, failureCategory };
}
