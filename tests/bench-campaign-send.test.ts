import assert from "node:assert/strict";
import test from "node:test";
import { mailgunStatus, sendMailgunBatch } from "../lib/mailgun";
import {
  assertIsolatedBenchDatabase,
  parseBenchOptions,
  projectCronWallMs,
  resolveBenchDatabaseUrl,
  startMockMailgunServer,
  summarizeTimings,
} from "../scripts/bench-campaign-send";

test("benchmark database guards refuse production .env DATABASE_URL and non-empty workspaces", () => {
  assert.throws(
    () => resolveBenchDatabaseUrl({ DATABASE_URL: "postgresql://prod/db" }),
    /BENCH_DATABASE_URL/,
  );
  assert.throws(
    () =>
      resolveBenchDatabaseUrl({
        DATABASE_URL: "postgresql://prod/db",
        BENCH_DATABASE_URL: "postgresql://prod/db",
      }),
    /matches DATABASE_URL/,
  );
  assert.equal(
    resolveBenchDatabaseUrl({
      DATABASE_URL: "postgresql://prod/db",
      BENCH_DATABASE_URL: "postgresql://localhost:5432/bench",
    }),
    "postgresql://localhost:5432/bench",
  );
  assert.throws(
    () => assertIsolatedBenchDatabase({ connections: 1, nonBenchPersons: 0 }),
    /non-empty workspace database/,
  );
  assert.throws(
    () => assertIsolatedBenchDatabase({ connections: 0, nonBenchPersons: 10 }),
    /non-empty workspace database/,
  );
  assert.doesNotThrow(() =>
    assertIsolatedBenchDatabase({ connections: 0, nonBenchPersons: 0 }),
  );
});

test("parseBenchOptions validates defaults and Mailgun probe quota guardrails", () => {
  const defaults = parseBenchOptions([]);
  assert.equal(defaults.count, 50_000);
  assert.equal(defaults.delayMs, 0);
  assert.equal(defaults.webhooks, 0);
  assert.equal(defaults.probeMailgun, false);

  const custom = parseBenchOptions([
    "--count",
    "10000",
    "--delay-ms",
    "450",
    "--webhooks",
    "250",
    "--webhook-concurrency",
    "8",
  ]);
  assert.equal(custom.count, 10_000);
  assert.equal(custom.delayMs, 450);
  assert.equal(custom.webhooks, 250);
  assert.equal(custom.webhookConcurrency, 8);

  assert.throws(
    () => parseBenchOptions(["--probe-mailgun"]),
    /confirm-mailgun-quota/,
  );
  assert.throws(
    () =>
      parseBenchOptions([
        "--probe-mailgun",
        "--confirm-mailgun-quota",
        "--probe-batches",
        "6",
        "--probe-batch-size",
        "1000",
      ]),
    /Safety cap exceeded/,
  );

  const probe = parseBenchOptions([
    "--probe-mailgun",
    "--confirm-mailgun-quota",
    "--probe-batches",
    "3",
    "--probe-batch-size",
    "1000",
    "--probe-concurrency",
    "3",
  ]);
  assert.equal(probe.probeMailgun, true);
  assert.equal(probe.probeBatches, 3);
  assert.equal(probe.probeBatchSize, 1_000);
  assert.equal(probe.probeConcurrency, 3);
});

test("startMockMailgunServer handles real mailgunStatus and sendMailgunBatch calls over loopback", async (t) => {
  const mock = await startMockMailgunServer({
    domain: "news.bench.example.invalid",
    delayMs: 25,
  });
  const prevBase = process.env.MAILGUN_API_BASE;
  process.env.MAILGUN_API_BASE = mock.baseUrl;
  t.after(async () => {
    if (prevBase === undefined) delete process.env.MAILGUN_API_BASE;
    else process.env.MAILGUN_API_BASE = prevBase;
    await mock.close();
  });

  const status = await mailgunStatus("mg_bench_mock");
  assert.equal(status.configured, true);
  assert.equal(status.domains.length, 1);
  assert.equal(status.domains[0]?.name, "news.bench.example.invalid");
  assert.equal(mock.domainCalls, 1);

  const result = await sendMailgunBatch(
    {
      domain: "news.bench.example.invalid",
      from: "Bench <news@bench.example.invalid>",
      subject: "Benchmark batch",
      html: "<p>Hello %recipient.first_name%</p>",
      replyTo: "news@bench.example.invalid",
      recipients: [
        {
          email: "one@bench.example.invalid",
          variables: { first_name: "One" },
        },
        {
          email: "two@bench.example.invalid",
          variables: { first_name: "Two" },
        },
      ],
    },
    "mg_bench_mock",
  );
  assert.equal(result.id, "<bench-batch-1@news.bench.example.invalid>");
  assert.equal(mock.batches.length, 1);
  assert.equal(mock.batches[0]?.recipientCount, 2);
  assert.equal(mock.batches[0]?.hasRecipientVariables, true);
  assert.ok((mock.batches[0]?.bodyBytes ?? 0) > 200);
  assert.ok((mock.batches[0]?.serverHandleMs ?? 0) >= 20);
});

test("summarizeTimings and projectCronWallMs compute percentiles and cron window gaps", () => {
  const stats = summarizeTimings([10, 20, 30, 40, 100]);
  assert.equal(stats.count, 5);
  assert.equal(stats.totalMs, 200);
  assert.equal(stats.avgMs, 40);
  assert.equal(stats.p50Ms, 30);
  assert.equal(stats.p95Ms, 100);
  assert.equal(stats.minMs, 10);
  assert.equal(stats.maxMs, 100);

  // Two 45s steps + a final 20s step under 60s cron ticks = 60s + 60s + 20s = 140s
  assert.equal(projectCronWallMs([45_000, 45_000, 20_000], 60_000), 140_000);
  // Single step finishing in 18s needs no waiting gap
  assert.equal(projectCronWallMs([18_000], 60_000), 18_000);
});
