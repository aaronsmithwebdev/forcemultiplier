import { AppError } from "./errors";

const DEFAULT_API_BASE = "https://api.mailgun.net";

export type MailgunDomain = {
  name: string;
  status: string;
  sending: boolean;
  type?: string;
};

export function mailgunApiBase(base = process.env.MAILGUN_API_BASE) {
  const trimmed = base?.trim();
  if (!trimmed) return DEFAULT_API_BASE;
  return trimmed.replace(/\/+$/, "");
}

function mailgunAuthHeader(key: string) {
  return `Basic ${Buffer.from(`api:${key.trim()}`).toString("base64")}`;
}

export class MailgunRateLimitError extends AppError {
  retryAfterSeconds: number | null;
  constructor(message: string, retryAfterSeconds: number | null = null) {
    super(message, 429);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function mailgunRequest(
  path: string,
  init: RequestInit = {},
  options: {
    key?: string;
    request?: typeof fetch;
    allowNotFound?: boolean;
    timeoutMs?: number;
    apiBase?: string;
  } = {},
) {
  const key = options.key ?? process.env.MAILGUN_API_KEY;
  const request = options.request ?? fetch;
  if (!key?.trim())
    throw new AppError("Mailgun is not configured. Add MAILGUN_API_KEY.", 409);
  const response = await request(`${mailgunApiBase(options.apiBase)}${path}`, {
    ...init,
    headers: {
      Authorization: mailgunAuthHeader(key),
      ...init.headers,
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    cache: "no-store",
    redirect: "error",
  });
  let data: any = {};
  try {
    data = await response.json();
  } catch {}
  if (options.allowNotFound && response.status === 404) return null;
  if (response.status === 401)
    throw new AppError(
      "Mailgun rejected the API key. Check MAILGUN_API_KEY.",
      409,
    );
  if (response.status === 403)
    throw new AppError(
      typeof data?.message === "string"
        ? data.message
        : "The Mailgun API key lacks permission for this action.",
      403,
    );
  if (response.status === 429) {
    const rawRetry = response.headers.get("retry-after");
    const retryAfter =
      rawRetry && /^\d+$/.test(rawRetry.trim())
        ? Number(rawRetry.trim())
        : null;
    throw new MailgunRateLimitError(
      typeof data?.message === "string"
        ? data.message
        : "Mailgun rate limit reached. Retrying automatically.",
      retryAfter,
    );
  }
  if (!response.ok)
    throw new AppError(
      typeof data?.message === "string"
        ? data.message
        : `Mailgun request failed (${response.status}).`,
      response.status < 500 ? 409 : 502,
    );
  return data;
}

export async function mailgunStatus(
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
  apiBase = process.env.MAILGUN_API_BASE,
) {
  if (!key?.trim())
    return {
      configured: false,
      domains: [] as MailgunDomain[],
      hasMore: false,
    };
  const data = await mailgunRequest(
    "/v4/domains?limit=100",
    {},
    { key, request, timeoutMs: 10_000, apiBase },
  );
  if (!Array.isArray(data?.items))
    throw new AppError("Mailgun returned an unexpected domain list.", 502);
  const domains: MailgunDomain[] = data.items
    .filter((item: any) => typeof item?.name === "string" && item.name.trim())
    .map((item: any) => {
      const state = String(item.state ?? "unknown")
        .toLowerCase()
        .slice(0, 50);
      const disabled = item.is_disabled === true;
      const verified = state === "active" && !disabled;
      return {
        name: String(item.name).trim().toLowerCase().slice(0, 253),
        status: verified ? "verified" : disabled ? "disabled" : state,
        sending: verified,
        ...(typeof item.type === "string"
          ? { type: item.type.slice(0, 50) }
          : {}),
      };
    });
  const totalCount =
    typeof data.total_count === "number" ? data.total_count : domains.length;
  return {
    configured: true,
    domains,
    hasMore: totalCount > domains.length,
  };
}

export function domainMatchesFrom(sendingDomain: string, fromDomain: string) {
  const sending = sendingDomain.trim().toLowerCase();
  const from = fromDomain.trim().toLowerCase();
  if (!sending || !from) return false;
  return sending === from || sending.endsWith(`.${from}`);
}

export function resolveMailgunSendingDomain(
  fromEmail: string,
  kind: "marketing" | "service",
  domains: readonly MailgunDomain[],
  overrides: {
    marketingDomain?: string;
    serviceDomain?: string;
  } = {
    marketingDomain: process.env.MAILGUN_MARKETING_DOMAIN,
    serviceDomain: process.env.MAILGUN_SERVICE_DOMAIN,
  },
): string | null {
  const fromDomain = fromEmail.split("@")[1]?.trim().toLowerCase();
  if (!fromDomain) return null;
  const active = domains
    .filter((item) => item.sending && item.status === "verified")
    .map((item) => item.name.toLowerCase());
  const aligned = active.filter((name) => domainMatchesFrom(name, fromDomain));
  if (!aligned.length) return null;

  const override = (
    kind === "marketing" ? overrides.marketingDomain : overrides.serviceDomain
  )
    ?.trim()
    .toLowerCase();
  if (override && aligned.includes(override)) return override;

  const preferred =
    kind === "marketing"
      ? [`news.${fromDomain}`, `mail.${fromDomain}`, `mg.${fromDomain}`]
      : [
          `service.${fromDomain}`,
          `transactional.${fromDomain}`,
          `mg.${fromDomain}`,
        ];
  for (const candidate of preferred)
    if (aligned.includes(candidate)) return candidate;

  const isServiceSub = (name: string) =>
    name.startsWith("service.") || name.startsWith("transactional.");
  const isMarketingSub = (name: string) =>
    name.startsWith("news.") || name.startsWith("marketing.");

  const matchingSubdomain = aligned.find((name) => {
    if (name === fromDomain) return false;
    return kind === "marketing" ? !isServiceSub(name) : !isMarketingSub(name);
  });
  if (matchingSubdomain) return matchingSubdomain;
  if (aligned.includes(fromDomain)) return fromDomain;
  return aligned[0] ?? null;
}

export type MailgunSingleMessage = {
  domain: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  headers?: Record<string, string>;
  variables?: Record<string, string>;
  tags?: string[];
};

export async function sendMailgunMessage(
  input: MailgunSingleMessage,
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
) {
  const form = new FormData();
  form.set("from", input.from);
  form.set("to", input.to);
  form.set("subject", input.subject);
  form.set("html", input.html);
  form.set("o:tracking", "no");
  if (input.replyTo) form.set("h:Reply-To", input.replyTo);
  for (const [name, value] of Object.entries(input.headers ?? {}))
    form.set(`h:${name}`, value);
  for (const [name, value] of Object.entries(input.variables ?? {}))
    form.set(`v:${name}`, value);
  for (const tag of input.tags ?? []) form.append("o:tag", tag);

  const data = await mailgunRequest(
    `/v3/${encodeURIComponent(input.domain)}/messages`,
    { method: "POST", body: form },
    { key, request, timeoutMs: 20_000 },
  );
  if (typeof data?.id !== "string" || !data.id)
    throw new AppError("Mailgun did not return a message ID.", 502);
  return { id: data.id as string };
}

export type MailgunBatchRecipient = {
  email: string;
  variables: Record<string, string>;
};

export type MailgunBatchInput = {
  domain: string;
  from: string;
  subject: string;
  html: string;
  replyTo: string;
  recipients: MailgunBatchRecipient[];
  headers?: Record<string, string>;
  variables?: Record<string, string>;
  tags?: string[];
  testMode?: boolean;
};

export async function sendMailgunBatch(
  input: MailgunBatchInput,
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
) {
  if (!input.recipients.length || input.recipients.length > 1000)
    throw new AppError("Mailgun batches require 1–1,000 recipients.");
  const form = new FormData();
  form.set("from", input.from);
  for (const recipient of input.recipients) form.append("to", recipient.email);
  form.set("subject", input.subject);
  form.set("html", input.html);
  form.set("h:Reply-To", input.replyTo);
  // First-party open pixels and click redirectors handle campaign tracking without double-rewriting.
  form.set("o:tracking-opens", "no");
  form.set("o:tracking-clicks", "no");
  for (const [name, value] of Object.entries(input.headers ?? {}))
    form.set(`h:${name}`, value);
  for (const [name, value] of Object.entries(input.variables ?? {}))
    form.set(`v:${name}`, value);
  for (const tag of input.tags ?? []) form.append("o:tag", tag);
  if (input.testMode) form.set("o:testmode", "yes");
  form.set(
    "recipient-variables",
    JSON.stringify(
      Object.fromEntries(
        input.recipients.map((recipient) => [
          recipient.email,
          recipient.variables,
        ]),
      ),
    ),
  );

  const data = await mailgunRequest(
    `/v3/${encodeURIComponent(input.domain)}/messages`,
    { method: "POST", body: form },
    { key, request, timeoutMs: 60_000 },
  );
  if (typeof data?.id !== "string" || !data.id)
    throw new AppError("Mailgun did not return a batch message ID.", 502);
  return { id: data.id as string };
}

export function marketingDomainsFrom(domains: readonly MailgunDomain[]) {
  const active = domains
    .filter((item) => item.sending && item.status === "verified")
    .map((item) => item.name.toLowerCase());
  const nonService = active.filter(
    (name) =>
      !name.startsWith("service.") && !name.startsWith("transactional."),
  );
  return nonService.length ? nonService : active;
}

export async function assertNoMailgunDeliverySuppression(
  email: string,
  domains: readonly string[],
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
) {
  const encoded = encodeURIComponent(email);
  for (const domain of domains) {
    const encodedDomain = encodeURIComponent(domain);
    const [bounce, complaint] = await Promise.all([
      mailgunRequest(
        `/v3/${encodedDomain}/bounces/${encoded}`,
        {},
        { key, request, allowNotFound: true, timeoutMs: 10_000 },
      ),
      mailgunRequest(
        `/v3/${encodedDomain}/complaints/${encoded}`,
        {},
        { key, request, allowNotFound: true, timeoutMs: 10_000 },
      ),
    ]);
    if (bounce !== null || complaint !== null)
      throw new AppError(
        `Mailgun has a delivery suppression (${bounce ? "bounce" : "complaint"}) on ${domain} for this address. Resubscription cannot remove delivery blocks.`,
        409,
      );
  }
}

export async function getMailgunUnsubscribe(
  email: string,
  domain: string,
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
) {
  return mailgunRequest(
    `/v3/${encodeURIComponent(domain)}/unsubscribes/${encodeURIComponent(email)}`,
    {},
    { key, request, allowNotFound: true, timeoutMs: 10_000 },
  );
}

export async function deleteMailgunUnsubscribe(
  email: string,
  domain: string,
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
) {
  await mailgunRequest(
    `/v3/${encodeURIComponent(domain)}/unsubscribes/${encodeURIComponent(email)}`,
    { method: "DELETE" },
    { key, request, allowNotFound: true, timeoutMs: 10_000 },
  );
}
