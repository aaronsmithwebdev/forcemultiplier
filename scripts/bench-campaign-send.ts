import { createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createParagraphBlock, type TemplateContent } from "@templatical/types";
import { Prisma } from "@prisma/client";
import {
  mailgunApiBase,
  mailgunStatus,
  marketingDomainsFrom,
  sendMailgunBatch,
} from "../lib/mailgun";

const BENCH_DOMAIN = "news.bench.example.invalid";
const BENCH_FROM_EMAIL = "news@bench.example.invalid";
const BENCH_WEBHOOK_KEY = "bench-mailgun-webhook-signing-key-0123456789";
const MAX_PROBE_MESSAGES = 5_000;
const SEED_CHUNK_SIZE = 5_000;
const CRON_INTERVAL_MS = 60_000;

export type BenchOptions = {
  help: boolean;
  count: number;
  delayMs: number;
  jitterMs: number;
  webhooks: number;
  webhookConcurrency: number;
  keep: boolean;
  probeMailgun: boolean;
  confirmMailgunQuota: boolean;
  probeBatches: number;
  probeBatchSize: number;
  probeConcurrency: number;
  domain?: string;
};

export type MockBatchRecord = {
  batchIndex: number;
  recipientCount: number;
  bodyBytes: number;
  hasRecipientVariables: boolean;
  serverHandleMs: number;
};

export type MockMailgunServer = {
  baseUrl: string;
  domain: string;
  batches: MockBatchRecord[];
  domainCalls: number;
  close: () => Promise<void>;
};

export type TimingStats = {
  count: number;
  totalMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
};

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
) {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid --${name} value "${raw}": expected an integer.`);
  }
  const value = Number(raw.trim());
  if (value < min || value > max) {
    throw new Error(
      `Invalid --${name} value ${value}: must be between ${min} and ${max}.`,
    );
  }
  return value;
}

export function parseBenchOptions(argv: string[]): BenchOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
      count: { type: "string" },
      "delay-ms": { type: "string" },
      "jitter-ms": { type: "string" },
      webhooks: { type: "string" },
      "webhook-concurrency": { type: "string" },
      keep: { type: "boolean", default: false },
      "probe-mailgun": { type: "boolean", default: false },
      "confirm-mailgun-quota": { type: "boolean", default: false },
      "probe-batches": { type: "string" },
      "probe-batch-size": { type: "string" },
      "probe-concurrency": { type: "string" },
      domain: { type: "string" },
    },
  });

  const options: BenchOptions = {
    help: Boolean(values.help),
    count: parsePositiveInt(values.count, 50_000, "count", 1, 200_000),
    delayMs: parsePositiveInt(values["delay-ms"], 0, "delay-ms", 0, 30_000),
    jitterMs: parsePositiveInt(values["jitter-ms"], 0, "jitter-ms", 0, 10_000),
    webhooks: parsePositiveInt(values.webhooks, 0, "webhooks", 0, 50_000),
    webhookConcurrency: parsePositiveInt(
      values["webhook-concurrency"],
      10,
      "webhook-concurrency",
      1,
      50,
    ),
    keep: Boolean(values.keep),
    probeMailgun: Boolean(values["probe-mailgun"]),
    confirmMailgunQuota: Boolean(values["confirm-mailgun-quota"]),
    probeBatches: parsePositiveInt(
      values["probe-batches"],
      3,
      "probe-batches",
      1,
      10,
    ),
    probeBatchSize: parsePositiveInt(
      values["probe-batch-size"],
      500,
      "probe-batch-size",
      1,
      1_000,
    ),
    probeConcurrency: parsePositiveInt(
      values["probe-concurrency"],
      1,
      "probe-concurrency",
      1,
      5,
    ),
    domain: values.domain?.trim() || undefined,
  };

  if (options.probeMailgun) {
    const total = options.probeBatches * options.probeBatchSize;
    if (total > MAX_PROBE_MESSAGES) {
      throw new Error(
        `Safety cap exceeded: --probe-batches (${options.probeBatches}) * --probe-batch-size (${options.probeBatchSize}) = ${total} > ${MAX_PROBE_MESSAGES}. Mailgun bills o:testmode=yes against quota.`,
      );
    }
    if (!options.confirmMailgunQuota) {
      throw new Error(
        `--probe-mailgun sends ${total.toLocaleString()} o:testmode=yes messages to live Mailgun (0 delivered, but Mailgun still counts them against monthly quota). Re-run with --confirm-mailgun-quota to proceed.`,
      );
    }
  }

  return options;
}

export function summarizeTimings(samples: readonly number[]): TimingStats {
  if (!samples.length) {
    return {
      count: 0,
      totalMs: 0,
      avgMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      minMs: 0,
      maxMs: 0,
    };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const totalMs = sorted.reduce((sum, value) => sum + value, 0);
  const percentile = (p: number) => {
    const index = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(p * sorted.length) - 1),
    );
    return sorted[index]!;
  };
  return {
    count: sorted.length,
    totalMs,
    avgMs: totalMs / sorted.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
  };
}

export function projectCronWallMs(
  stepDurationsMs: readonly number[],
  cronIntervalMs = CRON_INTERVAL_MS,
) {
  if (!stepDurationsMs.length) return 0;
  let total = 0;
  for (let i = 0; i < stepDurationsMs.length; i++) {
    const duration = stepDurationsMs[i]!;
    total +=
      i < stepDurationsMs.length - 1
        ? Math.max(duration, cronIntervalMs)
        : duration;
  }
  return total;
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export async function startMockMailgunServer(
  options: {
    domain?: string;
    delayMs?: number;
    jitterMs?: number;
  } = {},
): Promise<MockMailgunServer> {
  const domain = options.domain ?? BENCH_DOMAIN;
  const delayMs = options.delayMs ?? 0;
  const jitterMs = options.jitterMs ?? 0;
  const batches: MockBatchRecord[] = [];
  let domainCalls = 0;

  const server: Server = createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const path = (req.url ?? "/").split("?")[0] ?? "/";
        if (req.method === "GET" && path === "/v4/domains") {
          domainCalls += 1;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              total_count: 1,
              items: [{ name: domain, state: "active", is_disabled: false }],
            }),
          );
          return;
        }
        if (
          req.method === "POST" &&
          path === `/v3/${encodeURIComponent(domain)}/messages`
        ) {
          const started = performance.now();
          const body = await readRequestBody(req);
          const text = body.toString("utf8");
          const recipientMatches = text.match(
            /content-disposition:\s*form-data;\s*name="to"/gi,
          );
          const recipientCount = recipientMatches ? recipientMatches.length : 0;
          const hasRecipientVariables =
            /content-disposition:\s*form-data;\s*name="recipient-variables"/i.test(
              text,
            );
          const extraDelay =
            delayMs + (jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0);
          if (extraDelay > 0) await sleep(extraDelay);
          const batchIndex = batches.length + 1;
          batches.push({
            batchIndex,
            recipientCount,
            bodyBytes: body.byteLength,
            hasRecipientVariables,
            serverHandleMs: performance.now() - started,
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: `<bench-batch-${batchIndex}@${domain}>`,
              message: "Queued. Thank you.",
            }),
          );
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: `Mock Mailgun: unknown ${path}` }));
      } catch (error) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    domain,
    batches,
    get domainCalls() {
      return domainCalls;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function buildSampleTemplate(): {
  content: TemplateContent;
  footer: TemplateContent;
} {
  const settings = {
    width: 600,
    backgroundColor: "#ffffff",
    textColor: "#1a1a1a",
    linkUnderline: true,
    fontFamily: "Arial",
    locale: "en",
  };
  const content: TemplateContent = {
    blocks: [
      createParagraphBlock({
        content:
          "<p>Hi {{contact.FirstName|there}} {{contact.LastName}},</p><p>Thank you for supporting our community update. Here is a realistic multi-link marketing newsletter used to benchmark batch rendering, link instrumentation, and Mailgun recipient-variable serialization at scale.</p>",
      }),
      createParagraphBlock({
        content:
          '<p><a href="https://mito.org.au/donate">Donate now</a> | <a href="https://mito.org.au/events">Upcoming events</a> | <a href="https://mito.org.au/news">Read the latest research</a></p>',
      }),
      createParagraphBlock({
        content: "<p>Warm regards,<br/>The ForceMultiplier Benchmark Team</p>",
      }),
    ],
    settings,
  };
  const footer: TemplateContent = {
    blocks: [
      createParagraphBlock({
        content:
          '<p>You received this benchmark email at {{contact.Email}}. <a href="{{unsubscribe_url}}">Manage email preferences or unsubscribe</a>.</p>',
      }),
    ],
    settings,
  };
  return { content, footer };
}

function fmtMs(ms: number) {
  return ms >= 10_000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(1)}ms`;
}

function fmtDuration(ms: number) {
  if (ms < 1000) return `${ms.toFixed(0)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${minutes}m ${rem.toFixed(1)}s`;
}

function pct(part: number, total: number) {
  if (!total) return "0.0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

export function resolveBenchDatabaseUrl(
  env: Record<string, string | undefined>,
): string {
  const benchUrl = env.BENCH_DATABASE_URL?.trim();
  if (!benchUrl) {
    throw new Error(
      "Refusing to run against DATABASE_URL from .env. Set BENCH_DATABASE_URL to an isolated local Postgres or dedicated staging database.",
    );
  }
  const appUrl = env.DATABASE_URL?.trim();
  if (appUrl && benchUrl === appUrl) {
    throw new Error(
      "Refusing to run benchmark: BENCH_DATABASE_URL matches DATABASE_URL. Point BENCH_DATABASE_URL at a separate isolated database.",
    );
  }
  return benchUrl;
}

export function assertIsolatedBenchDatabase(counts: {
  connections: number;
  nonBenchPersons: number;
}) {
  if (counts.connections > 0 || counts.nonBenchPersons > 0) {
    throw new Error(
      `Refusing to write benchmark rows into a non-empty workspace database (${counts.connections} connections, ${counts.nonBenchPersons.toLocaleString()} non-benchmark people). Use a clean local or staging database via BENCH_DATABASE_URL.`,
    );
  }
}

function loadDotEnv() {
  if (existsSync(".env") && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(".env");
  }
}

function printHelp() {
  console.log(`Usage: npm run bench:send -- [options]

Local dry-run benchmark (default: 0 real emails sent, 0 Mailgun quota used):
  Requires BENCH_DATABASE_URL pointing to a clean isolated Postgres / staging DB
  (refuses to use DATABASE_URL from .env or any DB with real workspace data).
  --count <n>                Synthetic recipients to seed & send (default: 50000)
  --delay-ms <ms>            Simulated Mailgun HTTP latency per batch (default: 0)
  --jitter-ms <ms>           Random jitter added to --delay-ms (default: 0)
  --webhooks <n>             Replay <n> signed delivered webhooks after send (default: 0)
  --webhook-concurrency <n>  Concurrent webhook workers (default: 10)
  --keep                     Keep synthetic bench_* rows instead of cleaning up

Small live Mailgun calibration probe (uses o:testmode=yes; 0 emails delivered,
but Mailgun still counts test-mode messages against monthly quota, hard-capped at 5,000):
  --probe-mailgun            Enable live Mailgun o:testmode=yes latency probe
  --confirm-mailgun-quota    Required acknowledgement of Mailgun quota usage
  --probe-batches <n>        Number of batches (default: 3, max: 10)
  --probe-batch-size <n>     Recipients per batch (default: 500, max: 1000)
  --probe-concurrency <n>    In-flight parallel requests (default: 1, max: 5)
  --domain <domain>          Override sending domain

Examples:
  npm run bench:send -- --count 5000 --delay-ms 0
  npm run bench:send -- --count 50000 --delay-ms 600 --webhooks 200
  npm run bench:send -- --probe-mailgun --confirm-mailgun-quota --probe-batches 3 --probe-batch-size 1000
`);
}

async function runMailgunProbe(options: BenchOptions) {
  loadDotEnv();
  if (!/^[a-f0-9]{64}$/i.test(process.env.APP_ENCRYPTION_KEY ?? "")) {
    process.env.APP_ENCRYPTION_KEY = "b".repeat(64);
  }
  if (!process.env.APP_URL?.trim()) {
    process.env.APP_URL = "https://bench.example.invalid";
  }

  const [
    { renderCampaignHtml },
    { buildMailgunRecipientVariables, prepareMailgunHtml },
    { instrumentCampaignHtml, recipientTrackingKey },
  ] = await Promise.all([
    import("../lib/campaign-email"),
    import("../lib/campaign-sends"),
    import("../lib/campaign-tracking"),
  ]);

  const status = await mailgunStatus();
  if (!status.configured) {
    throw new Error(
      "MAILGUN_API_KEY is not configured in .env or environment.",
    );
  }
  const domain =
    options.domain ??
    process.env.MAILGUN_MARKETING_DOMAIN?.trim() ??
    marketingDomainsFrom(status.domains)[0];
  if (!domain) {
    throw new Error(
      "No verified Mailgun domain found. Pass --domain <verified-domain>.",
    );
  }
  const fromDomain = domain.replace(/^(news|mail|mg|marketing)\./i, "");
  const fromEmail = `bench@${fromDomain}`;
  const totalMessages = options.probeBatches * options.probeBatchSize;

  console.log("=== Live Mailgun o:testmode=yes Calibration Probe ===");
  console.log(`API base:       ${mailgunApiBase()}`);
  console.log(`Domain:         ${domain}`);
  console.log(
    `Plan:           ${options.probeBatches} batches × ${options.probeBatchSize} recipients = ${totalMessages.toLocaleString()} test-mode messages (concurrency=${options.probeConcurrency})`,
  );
  console.log(
    "Note:           o:testmode=yes delivers 0 emails, but Mailgun bills these messages against quota.\n",
  );

  const { content, footer } = buildSampleTemplate();
  const rendered = await renderCampaignHtml(content, footer);
  const prepared = prepareMailgunHtml(rendered, { serviceNotice: false });
  const sendId = `probe_${randomBytes(4).toString("hex")}`;
  const instrumented = instrumentCampaignHtml(
    prepared.html,
    sendId,
    "%recipient.tracking_id%",
  );

  const payloads = Array.from({ length: options.probeBatches }, (_, batchIdx) =>
    Array.from({ length: options.probeBatchSize }, (_, i) => {
      const idx = batchIdx * options.probeBatchSize + i + 1;
      const email = `${sendId}-${String(idx).padStart(5, "0")}@bench.example.invalid`;
      return {
        email,
        variables: buildMailgunRecipientVariables(
          {
            email,
            name: `Bench User${idx}`,
            trackingKey: recipientTrackingKey(email),
          },
          prepared.slots,
          sendId,
          false,
        ),
      };
    }),
  );

  const batchTimesMs: number[] = [];
  let nextIndex = 0;
  const wallStart = performance.now();

  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= payloads.length) return;
      const recipients = payloads[index]!;
      const t0 = performance.now();
      const result = await sendMailgunBatch({
        domain,
        from: `ForceMultiplier Probe <${fromEmail}>`,
        subject: `[BENCH PROBE ${sendId}] Batch ${index + 1}`,
        html: instrumented.html,
        replyTo: fromEmail,
        headers: {
          "List-Unsubscribe": "<%recipient.one_click_unsubscribe_url%>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
        variables: { send_id: sendId },
        tags: ["benchmark-probe"],
        recipients,
        testMode: true,
      });
      const elapsed = performance.now() - t0;
      batchTimesMs.push(elapsed);
      console.log(
        `  Batch ${index + 1}/${payloads.length}: ${recipients.length} recipients accepted in ${fmtMs(elapsed)} (id=${result.id})`,
      );
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(options.probeConcurrency, payloads.length) },
      worker,
    ),
  );

  const wallMs = performance.now() - wallStart;
  const stats = summarizeTimings(batchTimesMs);
  const perSec = totalMessages / (wallMs / 1000);
  const projected50kMs = (50_000 / perSec) * 1000;

  console.log("\n--- Probe Summary ---");
  console.log(
    `Batch RTT:      avg=${fmtMs(stats.avgMs)}, p50=${fmtMs(stats.p50Ms)}, p95=${fmtMs(stats.p95Ms)}, min=${fmtMs(stats.minMs)}, max=${fmtMs(stats.maxMs)}`,
  );
  console.log(
    `Throughput:     ${Math.round(perSec).toLocaleString()} recipients/sec (${Math.round(perSec * 60).toLocaleString()}/min)`,
  );
  console.log(
    `Mailgun-only 50k projection (at this concurrency & batch size): ${fmtDuration(projected50kMs)}`,
  );
  console.log(
    `Next step:      npm run bench:send -- --count 50000 --delay-ms ${Math.round(stats.p50Ms)}`,
  );
}

async function runMockBenchmark(options: BenchOptions) {
  loadDotEnv();
  const benchDatabaseUrl = resolveBenchDatabaseUrl(process.env);
  if (!/^[a-f0-9]{64}$/i.test(process.env.APP_ENCRYPTION_KEY ?? "")) {
    process.env.APP_ENCRYPTION_KEY = "b".repeat(64);
  }
  if (!process.env.CRON_SECRET?.trim()) {
    process.env.CRON_SECRET = "bench-cron-secret";
  }
  if ((process.env.MAILGUN_WEBHOOK_SIGNING_KEY?.trim().length ?? 0) < 16) {
    process.env.MAILGUN_WEBHOOK_SIGNING_KEY = BENCH_WEBHOOK_KEY;
  }
  if (!process.env.APP_URL?.trim()) {
    process.env.APP_URL = "https://bench.example.invalid";
  }

  const mock = await startMockMailgunServer({
    domain: BENCH_DOMAIN,
    delayMs: options.delayMs,
    jitterMs: options.jitterMs,
  });

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
    MAILGUN_API_BASE: process.env.MAILGUN_API_BASE,
    MAILGUN_API_KEY: process.env.MAILGUN_API_KEY,
    MAILGUN_MARKETING_DOMAIN: process.env.MAILGUN_MARKETING_DOMAIN,
    MAILGUN_SERVICE_DOMAIN: process.env.MAILGUN_SERVICE_DOMAIN,
  };
  process.env.DATABASE_URL = benchDatabaseUrl;
  process.env.DIRECT_URL = benchDatabaseUrl;
  process.env.MAILGUN_API_BASE = mock.baseUrl;
  process.env.MAILGUN_API_KEY = "mg_bench_mock";
  process.env.MAILGUN_MARKETING_DOMAIN = BENCH_DOMAIN;
  process.env.MAILGUN_SERVICE_DOMAIN = BENCH_DOMAIN;

  if (!mailgunApiBase().startsWith("http://127.0.0.1:")) {
    await mock.close();
    throw new Error(
      `Refusing to run benchmark: MAILGUN_API_BASE resolved to ${mailgunApiBase()} instead of loopback mock.`,
    );
  }

  const [
    { db },
    { campaignSendStep, recipientSummary },
    { receiveMailgunWebhook },
  ] = await Promise.all([
    import("../lib/db"),
    import("../lib/campaign-sends"),
    import("../lib/mailgun-webhooks"),
  ]);

  const runTag = `bench_${randomBytes(4).toString("hex")}`;
  const runEmails: string[] = [];

  // Hard network fence: block any outbound HTTP outside our local mock server.
  const origFetch = globalThis.fetch;
  const mailgunPostTimesMs: number[] = [];
  const mailgunDomainTimesMs: number[] = [];
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (!rawUrl.startsWith(mock.baseUrl)) {
      throw new Error(
        `Benchmark network guard blocked non-mock request to ${rawUrl}`,
      );
    }
    const t0 = performance.now();
    const res = await origFetch(input, init);
    const elapsed = performance.now() - t0;
    if (rawUrl.includes("/messages")) mailgunPostTimesMs.push(elapsed);
    else if (rawUrl.includes("/domains")) mailgunDomainTimesMs.push(elapsed);
    return res;
  }) as typeof fetch;

  // Mock only the 2 small consent metadata lookups so we exercise the full
  // marketing path (serviceNotice=false) without touching live Salesforce.
  const origSyncFind = db.salesforceSuppressionSync.findUnique;
  const origConnFind = db.connection.findUnique;
  const origFindMany = db.campaignRecipient.findMany;
  const origUpdateMany = db.campaignRecipient.updateMany;
  const origCreateMany = db.campaignRecipient.createMany;
  const origQueryRaw = db.$queryRaw;

  let phase: "idle" | "pending" | "sending" = "idle";
  const pendingQueryRawMs: number[] = [];
  const pendingCreateManyMs: number[] = [];
  const sendingFindManyMs: number[] = [];
  const sendingSuppressMs: number[] = [];
  const sendingUpdateManyMs: number[] = [];

  (db.salesforceSuppressionSync as any).findUnique = async () => ({
    id: "salesforce",
    enabled: true,
    orgId: runTag,
    baselineConfirmedAt: new Date(Date.now() - 86_400_000),
    cursor: new Date(Date.now() - 60_000),
    lastCompletedAt: new Date(Date.now() - 60_000),
    scanCursor: null,
    error: null,
  });
  (db.connection as any).findUnique = async () => ({
    externalId: runTag,
    tokens: "bench-mock-token",
  });

  (db.campaignRecipient as any).findMany = async function (...args: any[]) {
    const t0 = performance.now();
    const result = await origFindMany.apply(db.campaignRecipient, args as any);
    if (phase === "sending") sendingFindManyMs.push(performance.now() - t0);
    return result;
  };
  (db.campaignRecipient as any).updateMany = async function (...args: any[]) {
    const t0 = performance.now();
    const result = await origUpdateMany.apply(
      db.campaignRecipient,
      args as any,
    );
    if (phase === "sending") sendingUpdateManyMs.push(performance.now() - t0);
    return result;
  };
  (db.campaignRecipient as any).createMany = async function (...args: any[]) {
    const t0 = performance.now();
    const result = await origCreateMany.apply(
      db.campaignRecipient,
      args as any,
    );
    if (phase === "pending") pendingCreateManyMs.push(performance.now() - t0);
    return result;
  };
  (db as any).$queryRaw = async function (...args: any[]) {
    const t0 = performance.now();
    const result = await origQueryRaw.apply(db, args as any);
    const elapsed = performance.now() - t0;
    if (phase === "pending") pendingQueryRawMs.push(elapsed);
    else if (phase === "sending") sendingSuppressMs.push(elapsed);
    return result;
  };

  let seeded = false;
  let cleaned = false;
  const cleanup = async () => {
    if (!seeded || cleaned || options.keep) return;
    cleaned = true;
    const t0 = performance.now();
    try {
      await db.campaignTrackingEvent.deleteMany({ where: { sendId: runTag } });
      await db.campaignLink.deleteMany({ where: { sendId: runTag } });
      await db.campaignRecipient.deleteMany({ where: { sendId: runTag } });
      await db.campaignSend.deleteMany({ where: { id: runTag } });
      await db.campaign.deleteMany({ where: { id: runTag } });
      await db.audienceMember.deleteMany({ where: { runId: runTag } });
      await db.pullRun.deleteMany({ where: { id: runTag } });
      await db.audience.deleteMany({ where: { id: runTag } });
      while (true) {
        const chunk = await db.person.findMany({
          where: { orgId: runTag },
          select: { id: true },
          take: 1_000,
        });
        if (!chunk.length) break;
        await db.person.deleteMany({
          where: { id: { in: chunk.map((row) => row.id) } },
        });
      }
      console.log(
        `\nCleanup:        removed synthetic ${runTag} rows in ${fmtMs(performance.now() - t0)}`,
      );
    } catch (error) {
      console.error(
        `\nCleanup warning for ${runTag}:`,
        error instanceof Error ? error.message : error,
      );
    }
  };

  const onSignal = () => {
    console.log("\nInterrupted — cleaning up synthetic benchmark rows...");
    void cleanup().finally(async () => {
      await mock.close().catch(() => undefined);
      await db.$disconnect().catch(() => undefined);
      process.exit(130);
    });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const [connections, nonBenchPersons] = await Promise.all([
      db.connection.count(),
      db.person.count({ where: { NOT: { orgId: { startsWith: "bench_" } } } }),
    ]);
    assertIsolatedBenchDatabase({ connections, nonBenchPersons });

    console.log(
      "=== ForceMultiplier Campaign Send Benchmark (Local Mock Mailgun) ===",
    );
    console.log(`Run ID:         ${runTag}`);
    console.log(
      `Recipients:     ${options.count.toLocaleString()} synthetic @bench.example.invalid`,
    );
    console.log(
      `Mock Mailgun:   ${mock.baseUrl} (delay=${options.delayMs}ms, jitter=${options.jitterMs}ms)`,
    );
    console.log("Real emails:    0 (network fenced to 127.0.0.1)\n");

    // 1. Seed synthetic audience & campaign send
    seeded = true;
    const seedStart = performance.now();
    const { content, footer } = buildSampleTemplate();

    await db.audience.create({
      data: {
        id: runTag,
        name: `[BENCH] ${runTag} (${options.count})`,
        sourceType: "soql",
        query: "SELECT Id, Email, FirstName, LastName FROM Contact",
        fields: ["Email", "FirstName", "LastName"],
        orgId: runTag,
      },
    });
    await db.pullRun.create({
      data: {
        id: runTag,
        audienceId: runTag,
        status: "completed",
        query: "SELECT Id, Email, FirstName, LastName FROM Contact",
        fields: ["Email", "FirstName", "LastName"],
        orgId: runTag,
        total: options.count,
        processed: options.count,
        finishedAt: new Date(),
      },
    });

    for (let offset = 0; offset < options.count; offset += SEED_CHUNK_SIZE) {
      const size = Math.min(SEED_CHUNK_SIZE, options.count - offset);
      const people = [];
      const members = [];
      for (let i = 0; i < size; i++) {
        const index = offset + i + 1;
        const personId = `${runTag}_p_${index}`;
        const email = `${runTag}-${String(index).padStart(6, "0")}@bench.example.invalid`;
        if (runEmails.length < options.webhooks) runEmails.push(email);
        const firstName = `Donor${index}`;
        const lastName = `Bench`;
        people.push({
          id: personId,
          orgId: runTag,
          email,
          firstName,
          lastName,
          optedOut: false,
          unavailable: false,
          source: "benchmark",
        });
        members.push({
          runId: runTag,
          personId,
          deliveryKey: personId,
          email,
          normalizedEmail: email,
          name: `${firstName} ${lastName}`,
          optedOut: false,
          data: { FirstName: firstName, LastName: lastName, Email: email },
        });
      }
      await db.person.createMany({ data: people });
      await db.audienceMember.createMany({ data: members });
    }

    await db.campaign.create({
      data: {
        id: runTag,
        name: `[BENCH] ${runTag}`,
        status: "draft",
        content: content as unknown as Prisma.InputJsonValue,
        subject: `[BENCH] Performance Test (${options.count.toLocaleString()})`,
        fromName: "ForceMultiplier Benchmark",
        fromEmail: BENCH_FROM_EMAIL,
        replyToEmail: BENCH_FROM_EMAIL,
        serviceNotice: false,
        audienceIds: [runTag],
        createdBy: "benchmark",
      },
    });
    await db.campaignSend.create({
      data: {
        id: runTag,
        campaignId: runTag,
        status: "pending",
        content: content as unknown as Prisma.InputJsonValue,
        subject: `[BENCH] Performance Test (${options.count.toLocaleString()})`,
        fromName: "ForceMultiplier Benchmark",
        fromEmail: BENCH_FROM_EMAIL,
        replyToEmail: BENCH_FROM_EMAIL,
        serviceNotice: false,
        footerName: "Benchmark Footer",
        footerContent: footer as unknown as Prisma.InputJsonValue,
        includeAudienceIds: [runTag],
        excludeAudienceIds: [],
        includeRunIds: [runTag],
        excludeRunIds: [],
        manualExclusions: [],
        exclusionRules: { conjunction: "AND", items: [] },
        createdBy: "benchmark",
      },
    });
    const seedMs = performance.now() - seedStart;
    console.log(
      `Seeded ${options.count.toLocaleString()} contacts in ${fmtDuration(seedMs)} (not counted in send time)`,
    );

    // 2. Benchmark pre-send recipientSummary (UI audience count query)
    const previewStart = performance.now();
    const previewCounts = await recipientSummary(
      [runTag],
      [],
      [],
      { conjunction: "AND", items: [] },
      false,
    );
    const previewMs = performance.now() - previewStart;
    console.log(
      `Audience preview (recipientSummary): ${fmtMs(previewMs)} (${previewCounts.recipients.toLocaleString()} eligible)`,
    );

    // 3. Benchmark `pending` phase (snapshot build)
    phase = "pending";
    const pendingStart = performance.now();
    const afterPending = await campaignSendStep(runTag);
    const pendingMs = performance.now() - pendingStart;
    phase = "idle";
    if (!afterPending || afterPending.status !== "sending") {
      throw new Error(
        `Expected status "sending" after pending step, got "${afterPending?.status}" (${afterPending?.error ?? "no error"}).`,
      );
    }

    // 4. Benchmark `sending` phase (loop campaignSendStep until status === "sent")
    const stepDurationsMs: number[] = [];
    const sendingStart = performance.now();
    let status = afterPending.status;
    let guard = 0;
    while (status === "sending") {
      if (++guard > 200) {
        throw new Error("Aborted benchmark after 200 send steps.");
      }
      phase = "sending";
      const stepStart = performance.now();
      const beforeBatches = mock.batches.length;
      const updated = await campaignSendStep(runTag);
      const stepMs = performance.now() - stepStart;
      phase = "idle";
      stepDurationsMs.push(stepMs);
      const batchesInStep = mock.batches.length - beforeBatches;
      status = updated?.status ?? "unknown";
      console.log(
        `  Step ${stepDurationsMs.length}: ${batchesInStep} batches sent in ${fmtDuration(stepMs)} (status=${status})`,
      );
      if (updated?.error) {
        throw new Error(`campaignSendStep reported error: ${updated.error}`);
      }
    }
    const sendingWallMs = performance.now() - sendingStart;
    if (status !== "sent") {
      throw new Error(`Send finished with unexpected status "${status}".`);
    }

    // Compute stats
    const pendingQueryMs = summarizeTimings(pendingQueryRawMs).totalMs;
    const pendingInsertStats = summarizeTimings(pendingCreateManyMs);
    const pendingOtherMs = Math.max(
      0,
      pendingMs - pendingQueryMs - pendingInsertStats.totalMs,
    );

    const findStats = summarizeTimings(sendingFindManyMs);
    const suppressStats = summarizeTimings(sendingSuppressMs);
    const mailgunStats = summarizeTimings(mailgunPostTimesMs);
    const domainStats = summarizeTimings(mailgunDomainTimesMs);
    const updateStats = summarizeTimings(sendingUpdateManyMs);
    const accountedSendingMs =
      findStats.totalMs +
      suppressStats.totalMs +
      mailgunStats.totalMs +
      domainStats.totalMs +
      updateStats.totalMs;
    const jsAndSetupMs = Math.max(0, sendingWallMs - accountedSendingMs);

    const totalRecipientsSent = mock.batches.reduce(
      (sum, item) => sum + item.recipientCount,
      0,
    );
    const avgPayloadKb =
      mock.batches.reduce((sum, item) => sum + item.bodyBytes, 0) /
      Math.max(1, mock.batches.length) /
      1024;
    const throughputPerSec = totalRecipientsSent / (sendingWallMs / 1000);
    const cronProjectedMs = projectCronWallMs(stepDurationsMs);

    // Check if findMany degrades over time (first 5 vs last 5 non-empty batches)
    const nonEmptyFindTimes = sendingFindManyMs.slice(0, mock.batches.length);
    const sampleWindow = Math.min(5, Math.floor(nonEmptyFindTimes.length / 2));
    const earlyFindAvg =
      sampleWindow > 0
        ? summarizeTimings(nonEmptyFindTimes.slice(0, sampleWindow)).avgMs
        : null;
    const lateFindAvg =
      sampleWindow > 0
        ? summarizeTimings(nonEmptyFindTimes.slice(-sampleWindow)).avgMs
        : null;

    console.log("\n================ BENCHMARK REPORT ================");
    console.log(
      `Phase 1 — pending (snapshot build): ${fmtDuration(pendingMs)}`,
    );
    console.log(
      `  recipientRows CTE SQL:            ${fmtMs(pendingQueryMs)} (${pct(pendingQueryMs, pendingMs)})`,
    );
    console.log(
      `  CampaignRecipient createMany ×${pendingInsertStats.count}:  ${fmtMs(pendingInsertStats.totalMs)} (${pct(pendingInsertStats.totalMs, pendingMs)}, avg ${fmtMs(pendingInsertStats.avgMs)}/chunk)`,
    );
    console.log(
      `  MJML render + instrumentation:    ${fmtMs(pendingOtherMs)} (${pct(pendingOtherMs, pendingMs)})`,
    );

    console.log(
      `\nPhase 2 — sending (${mock.batches.length} batches, ${totalRecipientsSent.toLocaleString()} recipients, avg payload ${avgPayloadKb.toFixed(1)} KB):`,
    );
    console.log(
      `  Continuous wall time:             ${fmtDuration(sendingWallMs)} (${Math.round(throughputPerSec).toLocaleString()} rec/s | ${Math.round(throughputPerSec * 60).toLocaleString()} rec/min)`,
    );
    console.log(
      `  Steps (45s budget windows):       ${stepDurationsMs.length} (projected 1-min Vercel Cron time: ${fmtDuration(cronProjectedMs)})`,
    );
    console.log("  Per-operation breakdown:");
    console.log(
      `    findMany (next 500 selected):   ${fmtMs(findStats.totalMs).padStart(8)} (${pct(findStats.totalMs, sendingWallMs).padStart(5)}) | avg ${fmtMs(findStats.avgMs)}, p50 ${fmtMs(findStats.p50Ms)}, p95 ${fmtMs(findStats.p95Ms)}`,
    );
    if (earlyFindAvg !== null && lateFindAvg !== null) {
      console.log(
        `      └─ drift check (first ${sampleWindow} vs last ${sampleWindow}): ${fmtMs(earlyFindAvg)} → ${fmtMs(lateFindAvg)}`,
      );
    }
    console.log(
      `    suppressedEmailsInBatch SQL:    ${fmtMs(suppressStats.totalMs).padStart(8)} (${pct(suppressStats.totalMs, sendingWallMs).padStart(5)}) | avg ${fmtMs(suppressStats.avgMs)}, p50 ${fmtMs(suppressStats.p50Ms)}, p95 ${fmtMs(suppressStats.p95Ms)}`,
    );
    console.log(
      `    Mailgun HTTP POST (mock):       ${fmtMs(mailgunStats.totalMs).padStart(8)} (${pct(mailgunStats.totalMs, sendingWallMs).padStart(5)}) | avg ${fmtMs(mailgunStats.avgMs)}, p50 ${fmtMs(mailgunStats.p50Ms)}, p95 ${fmtMs(mailgunStats.p95Ms)}`,
    );
    console.log(
      `    updateMany (mark submitted):    ${fmtMs(updateStats.totalMs).padStart(8)} (${pct(updateStats.totalMs, sendingWallMs).padStart(5)}) | avg ${fmtMs(updateStats.avgMs)}, p50 ${fmtMs(updateStats.p50Ms)}, p95 ${fmtMs(updateStats.p95Ms)}`,
    );
    console.log(
      `    Step setup + JS/HMAC/FormData:  ${fmtMs(jsAndSetupMs).padStart(8)} (${pct(jsAndSetupMs, sendingWallMs).padStart(5)})`,
    );

    const ranked = [
      { label: "Mailgun HTTP POST", ms: mailgunStats.totalMs },
      { label: "suppressedEmailsInBatch SQL", ms: suppressStats.totalMs },
      { label: "findMany (fetch next batch)", ms: findStats.totalMs },
      { label: "updateMany (mark submitted)", ms: updateStats.totalMs },
      { label: "Step setup + JS/HMAC/FormData", ms: jsAndSetupMs },
    ].sort((a, b) => b.ms - a.ms);
    console.log(
      `\n  Top sending bottleneck:           ${ranked[0]!.label} (${pct(ranked[0]!.ms, sendingWallMs)} of sending time)`,
    );

    // 5. Optional post-send delivered webhook storm benchmark
    if (options.webhooks > 0 && runEmails.length > 0) {
      const signingKey = process.env.MAILGUN_WEBHOOK_SIGNING_KEY!;
      const nowSec = Math.floor(Date.now() / 1000);
      const webhookTimesMs: number[] = [];
      let nextWebhook = 0;
      const webhookStart = performance.now();

      const webhookWorker = async () => {
        while (true) {
          const i = nextWebhook++;
          if (i >= runEmails.length) return;
          const email = runEmails[i]!;
          const token = `bench_tok_${runTag}_${i}`;
          const timestamp = String(nowSec);
          const signature = createHmac("sha256", signingKey)
            .update(`${timestamp}${token}`)
            .digest("hex");
          const payload = JSON.stringify({
            signature: { timestamp, token, signature },
            "event-data": {
              id: `bench_ev_${runTag}_${i}`,
              event: "delivered",
              timestamp: nowSec,
              recipient: email,
              "user-variables": { send_id: runTag },
              message: {
                headers: {
                  "message-id": `<bench-msg-${i}@${BENCH_DOMAIN}>`,
                },
              },
            },
          });
          const t0 = performance.now();
          await receiveMailgunWebhook(payload, signingKey, nowSec * 1000);
          webhookTimesMs.push(performance.now() - t0);
        }
      };

      await Promise.all(
        Array.from(
          { length: Math.min(options.webhookConcurrency, runEmails.length) },
          webhookWorker,
        ),
      );
      const webhookWallMs = performance.now() - webhookStart;
      const webhookStats = summarizeTimings(webhookTimesMs);
      const eventsPerSec = runEmails.length / (webhookWallMs / 1000);
      const projected50kWebhooksMs = (50_000 / eventsPerSec) * 1000;

      console.log(
        `\nPhase 3 — delivered webhooks (${runEmails.length.toLocaleString()} events, concurrency=${options.webhookConcurrency}):`,
      );
      console.log(
        `  Wall time:                        ${fmtDuration(webhookWallMs)} (${eventsPerSec.toFixed(1)} events/sec)`,
      );
      console.log(
        `  Per-webhook latency:              avg ${fmtMs(webhookStats.avgMs)}, p50 ${fmtMs(webhookStats.p50Ms)}, p95 ${fmtMs(webhookStats.p95Ms)}`,
      );
      console.log(
        `  Projected 50,000 webhooks:        ${fmtDuration(projected50kWebhooksMs)}`,
      );
    }

    const totalEndToEndMs = pendingMs + sendingWallMs;
    console.log(
      `\nTotal (pending + sending):          ${fmtDuration(totalEndToEndMs)} (with 1-min cron gaps: ${fmtDuration(pendingMs + cronProjectedMs)})`,
    );
    console.log("==================================================");
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    globalThis.fetch = origFetch;
    (db.salesforceSuppressionSync as any).findUnique = origSyncFind;
    (db.connection as any).findUnique = origConnFind;
    (db.campaignRecipient as any).findMany = origFindMany;
    (db.campaignRecipient as any).updateMany = origUpdateMany;
    (db.campaignRecipient as any).createMany = origCreateMany;
    (db as any).$queryRaw = origQueryRaw;

    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DIRECT_URL === undefined) delete process.env.DIRECT_URL;
    else process.env.DIRECT_URL = prevEnv.DIRECT_URL;
    if (prevEnv.MAILGUN_API_BASE === undefined)
      delete process.env.MAILGUN_API_BASE;
    else process.env.MAILGUN_API_BASE = prevEnv.MAILGUN_API_BASE;
    if (prevEnv.MAILGUN_API_KEY === undefined)
      delete process.env.MAILGUN_API_KEY;
    else process.env.MAILGUN_API_KEY = prevEnv.MAILGUN_API_KEY;
    if (prevEnv.MAILGUN_MARKETING_DOMAIN === undefined)
      delete process.env.MAILGUN_MARKETING_DOMAIN;
    else
      process.env.MAILGUN_MARKETING_DOMAIN = prevEnv.MAILGUN_MARKETING_DOMAIN;
    if (prevEnv.MAILGUN_SERVICE_DOMAIN === undefined)
      delete process.env.MAILGUN_SERVICE_DOMAIN;
    else process.env.MAILGUN_SERVICE_DOMAIN = prevEnv.MAILGUN_SERVICE_DOMAIN;

    await cleanup();
    await mock.close();
    await db.$disconnect();
  }
}

async function main() {
  const options = parseBenchOptions(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (options.probeMailgun) {
    await runMailgunProbe(options);
    return;
  }
  await runMockBenchmark(options);
}

const isDirectEntry =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
