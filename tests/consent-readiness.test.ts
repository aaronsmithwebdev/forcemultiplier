import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createParagraphBlock } from "@templatical/types";
import { db } from "../lib/db";
import { marketingConsentReadiness } from "../lib/consent-readiness";
import {
  campaignSendStep,
  cancelCampaignSend,
  startCampaignSend,
} from "../lib/campaign-sends";
import { confirmConsentBaseline } from "../lib/suppressions";

const now = Date.parse("2026-10-06T03:00:00Z");
function mock(t: TestContext, target: any, name: string, fn: any) {
  const original = target[name];
  target[name] = fn;
  t.after(() => {
    target[name] = original;
  });
}

function setup(t: TestContext) {
  const env = { ...process.env };
  t.after(() => {
    process.env = env;
  });
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  process.env.CRON_SECRET = "test-cron";
  process.env.MAILGUN_WEBHOOK_SIGNING_KEY = "mailgun-test-signing-key-123456";
  process.env.MAILGUN_API_KEY = "test-mailgun";
  mock(t, Date, "now", () => now);
  mock(t, globalThis, "fetch", () => {
    throw new Error("Unexpected provider call");
  });
  const sync = {
    enabled: true,
    orgId: "org-1",
    baselineConfirmedAt: new Date(now - 86400000),
    cursor: new Date(now - 300000),
    lastCompletedAt: new Date(now - 299000),
    scanCursor: null,
    error: null,
  };
  const account = { externalId: "org-1", tokens: "encrypted-test" };
  const runs = [
    { orgId: "org-1", status: "completed", audience: { sourceType: "soql" } },
  ];
  mock(t, db.salesforceSuppressionSync, "findUnique", async () => sync);
  mock(t, db.connection, "findUnique", async () => account);
  mock(t, db.workspaceSettings, "findUnique", async () => ({
    audienceFreshnessDays: 3,
  }));
  mock(t, db.pullRun, "findMany", async ({ select }: any) => {
    assert.equal(select.members, undefined);
    return select.finishedAt
      ? [{ id: "run-1", finishedAt: new Date(now - 3_600_000) }]
      : runs;
  });
  return { sync, account, runs };
}

test("readiness uses completed consent coverage, not audience age or a running scan", async (t) => {
  const { sync } = setup(t);
  Object.assign(sync, { scanCursor: "/query/next-page" });
  assert.equal(
    (await marketingConsentReadiness(["old-run", "old-run"])).ready,
    true,
  );
  sync.cursor = new Date(now - 15 * 60000);
  assert.equal((await marketingConsentReadiness(["old-run"])).ready, true);
  sync.cursor = new Date(now - 15 * 60000 - 1);
  sync.lastCompletedAt = new Date(now);
  assert.match(
    (await marketingConsentReadiness(["old-run"])).reason!,
    /15 minutes/,
  );
});

test("readiness blocks incomplete, unhealthy or unverified consent sources", async (t) => {
  const { sync, account, runs } = setup(t);
  const cases = [
    [sync, "enabled", false, /Enable Salesforce/],
    [sync, "baselineConfirmedAt", null, /Confirm the historical/],
    [sync, "cursor", null, /first complete/],
    [sync, "lastCompletedAt", null, /first complete/],
    [sync, "error", "provider failed", /sync error/],
    [sync, "cursor", new Date(now + 1), /clock/],
    [sync, "orgId", "old-org", /connected org/],
    [account, "tokens", null, /Connect Salesforce/],
    [account, "externalId", null, /Connect Salesforce/],
    [process.env, "CRON_SECRET", "", /scheduled/],
    [process.env, "MAILGUN_WEBHOOK_SIGNING_KEY", "", /webhook/],
    [process.env, "MAILGUN_WEBHOOK_SIGNING_KEY", "short", /webhook/],
    [runs[0], "orgId", "other-org", /Selected snapshots/],
    [runs[0], "status", "running", /Selected snapshots/],
    [runs[0].audience, "sourceType", "unknown-source", /Other sources/],
  ] as const;
  for (const [target, key, value, expected] of cases) {
    const object = target as any;
    const original = object[key];
    object[key] = value;
    assert.match(
      (await marketingConsentReadiness(["run-1"])).reason!,
      expected,
    );
    object[key] = original;
  }
  assert.equal((await marketingConsentReadiness([])).ready, false);
  runs.length = 0;
  assert.equal((await marketingConsentReadiness(["missing"])).ready, false);
  mock(t, db.salesforceSuppressionSync, "findUnique", async () => null);
  assert.equal((await marketingConsentReadiness()).ready, false);
});

const content = {
  blocks: [createParagraphBlock({ content: "<p>Test content</p>" })],
  settings: {
    width: 600,
    backgroundColor: "#ffffff",
    textColor: "#000000",
    linkUnderline: true,
    fontFamily: "Arial",
    locale: "en",
  },
};

test("initial marketing submission is rejected before provider calls or job creation", async (t) => {
  const { sync } = setup(t);
  sync.enabled = false;
  mock(t, db.campaign, "findUnique", async () => ({
    id: "campaign-1",
    audienceIds: ["audience-1"],
    exclusionAudienceIds: [],
    subject: "Test",
    fromName: "Test",
    fromEmail: "test@example.org",
    replyToEmail: "reply@example.org",
    footer: { content },
    serviceNotice: false,
    preferenceCategoryId: "",
    preferenceExclusionIds: [],
  }));
  mock(t, db.audience, "findMany", async () => [
    { id: "audience-1", runs: [{ id: "run-1" }] },
  ]);
  mock(t, db.campaignSend, "create", async () => {
    assert.fail("Unready campaign was queued");
  });
  await assert.rejects(
    startCampaignSend("campaign-1", "user-1"),
    /Enable Salesforce/,
  );
});

function sending(t: TestContext, status: string, serviceNotice = false) {
  const send = {
    id: "send-1",
    campaignId: "campaign-1",
    status,
    serviceNotice,
    includeRunIds: ["run-1"],
    excludeRunIds: [],
    includeAudienceIds: ["audience-1"],
    excludeAudienceIds: [],
    refreshRunIds: [] as string[],
    refreshBeforeSend: false,
    manualExclusions: [],
    exclusionRules: { conjunction: "AND", items: [] },
    scheduledAt: null as Date | null,
    leaseUntil: null as Date | null,
    error: null as string | null,
    content,
    footerContent: content,
    subject: "Test",
    fromName: "Test",
    fromEmail: "test@example.org",
    replyToEmail: "reply@example.org",
    preferenceCategoryId: "",
    preferenceExclusionIds: [],
  };
  mock(t, db.campaignSend, "findUnique", async () => send);
  mock(t, db.campaignSend, "updateMany", async ({ data }: any) => {
    Object.assign(send, data);
    return { count: 1 };
  });
  mock(t, db.campaignSend, "update", async ({ data }: any) => {
    Object.assign(send, data);
    return send;
  });
  mock(t, db, "$queryRaw", async () => []);
  mock(t, db, "$transaction", async (ops: any[]) => Promise.all(ops));
  mock(t, db.campaignRecipient, "updateMany", async () => ({ count: 1 }));
  mock(t, db.campaignLink, "createMany", async () => ({ count: 0 }));
  mock(t, db.campaign, "update", async () => ({}));
  return send;
}

function mailgunDomainsResponse() {
  return Response.json({
    total_count: 2,
    items: [
      { name: "news.example.org", state: "active", is_disabled: false },
      { name: "service.example.org", state: "active", is_disabled: false },
    ],
  });
}

for (const { label, force, ageHours, scheduled } of [
  { label: "stale", force: false, ageHours: 96, scheduled: false },
  { label: "forced", force: true, ageHours: 24, scheduled: false },
  {
    label: "due-to-expire scheduled",
    force: false,
    ageHours: 73,
    scheduled: true,
  },
]) {
  test(`${label} audience refresh finishes before recipient selection`, async (t) => {
    setup(t);
    const send = sending(t, "refreshing");
    send.refreshBeforeSend = force;
    const target = scheduled ? new Date(now + 2 * 3_600_000) : new Date();
    if (scheduled) send.scheduledAt = target;
    let completed = false;
    mock(t, db.audience, "findMany", async () => [
      {
        id: "audience-1",
        exclusionAudienceIds: [],
        runs: [{ id: completed ? "run-2" : "run-1" }],
      },
    ]);
    mock(t, db.audience, "findUnique", async () => ({
      id: "audience-1",
      orgId: "org-1",
      sourceType: "import",
      query: "import",
      fields: [],
      manualVersion: 0,
    }));
    mock(t, db.workspaceSettings, "findUnique", async () => ({
      audienceFreshnessDays: 3,
    }));
    mock(t, db.pullRun, "findMany", async ({ select }: any) =>
      select.finishedAt
        ? [
            {
              id: completed ? "run-2" : "run-1",
              audienceId: "audience-1",
              finishedAt: new Date(target.getTime() - ageHours * 3_600_000),
            },
          ]
        : select.status
          ? completed
            ? [
                {
                  id: "run-2",
                  audienceId: "audience-1",
                  status: "completed",
                  error: null,
                },
              ]
            : []
          : [{ fields: [] }],
    );
    mock(t, db.pullRun, "findFirst", async () => null);
    mock(t, db.pullRun, "create", async () => ({ id: "run-2" }));
    mock(t, db.campaignSend, "updateMany", async ({ data }: any) => {
      if (data.refreshRunIds?.push) {
        send.refreshRunIds.push(data.refreshRunIds.push);
        const { refreshRunIds, ...rest } = data;
        Object.assign(send, rest);
      } else Object.assign(send, data);
      return { count: 1 };
    });
    await campaignSendStep(send.id);
    assert.equal(send.status, "refreshing");
    assert.deepEqual(send.refreshRunIds, ["run-2"]);
    completed = true;
    await campaignSendStep(send.id);
    assert.equal(send.status, "pending");
    assert.deepEqual(send.includeRunIds, ["run-2"]);
  });
}

test("scheduled audience refresh waits until three hours before sending", async (t) => {
  setup(t);
  const send = sending(t, "refreshing");
  send.scheduledAt = new Date(now + 4 * 3_600_000);
  await campaignSendStep(send.id);
  assert.equal(send.status, "refreshing");
  assert.equal(send.leaseUntil, null);
});

for (const stage of ["pending", "sending"]) {
  test(`${stage} campaign auto-syncs stale consent and holds safely while sync is busy`, async (t) => {
    const { sync } = setup(t);
    sync.cursor = new Date(now - 16 * 60000);
    mock(t, db.salesforceSuppressionSync, "updateMany", async () => ({
      count: 0,
    }));
    const send = sending(t, stage);
    await campaignSendStep(send.id);
    assert.equal(send.status, stage);
    assert.match(send.error!, /Syncing latest Salesforce opt-outs/);
    assert.equal((send.leaseUntil as unknown as Date).getTime(), now + 10000);
  });
}

test("stale opt-out cursor still lets staff start a marketing campaign without visiting Suppressions", async (t) => {
  const { sync } = setup(t);
  sync.cursor = new Date(now - 30 * 60000);
  mock(t, db.campaign, "findUnique", async () => ({
    id: "campaign-1",
    send: null,
    audienceIds: ["audience-1"],
    exclusionAudienceIds: [],
    subject: "Test",
    fromName: "Test",
    fromEmail: "test@example.org",
    replyToEmail: "reply@example.org",
    content,
    footer: { name: "Footer", content },
    serviceNotice: false,
    preferenceCategoryId: "",
    preferenceExclusionIds: [],
    manualExclusions: [],
    exclusionRules: { conjunction: "AND", items: [] },
  }));
  mock(t, db.audience, "findMany", async () => [
    { id: "audience-1", exclusionAudienceIds: [], runs: [{ id: "run-1" }] },
  ]);
  mock(t, globalThis, "fetch", async () => mailgunDomainsResponse());
  let created: any;
  mock(t, db.campaignSend, "create", async ({ data }: any) => {
    created = data;
    return data;
  });
  await startCampaignSend("campaign-1", "user-1");
  assert.equal(created.status, "refreshing");
});

test("scheduled campaign waits locally, checks consent, then transitions to sending and dispatches via Mailgun", async (t) => {
  setup(t);
  const send = sending(t, "waiting");
  send.scheduledAt = new Date("2030-12-05T22:00:00Z");
  await campaignSendStep(send.id);
  assert.equal(send.status, "waiting");
  send.scheduledAt = new Date("2026-01-01T00:00:00Z");
  await campaignSendStep(send.id);
  assert.equal(send.status, "sending");

  const stored = [
    {
      sendId: send.id,
      email: "a@example.org",
      name: "Ada",
      trackingKey: "trk_a",
      status: "selected",
      data: {},
    },
  ];
  mock(t, db.campaignRecipient, "findMany", async () =>
    stored.filter((r) => r.status === "selected"),
  );
  mock(t, db.campaignRecipient, "updateMany", async ({ where, data }: any) => {
    for (const row of stored) {
      if (!where.email || where.email.in.includes(row.email))
        Object.assign(row, data);
    }
    return { count: 1 };
  });
  let batchCalls = 0;
  mock(t, globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/v4/domains")) return mailgunDomainsResponse();
    assert.equal(url, "https://api.mailgun.net/v3/news.example.org/messages");
    const form = init?.body as FormData;
    assert.equal(
      form.get("h:List-Unsubscribe-Post"),
      "List-Unsubscribe=One-Click",
    );
    batchCalls++;
    return Response.json({ id: "<mg-1@news.example.org>" });
  });
  await campaignSendStep(send.id);
  assert.equal(send.status, "sent");
  assert.equal(batchCalls, 1);
});

test("late opt-outs are skipped per batch instead of aborting the whole campaign", async (t) => {
  setup(t);
  const send = sending(t, "sending");
  const stored = [
    {
      sendId: send.id,
      email: "keep@example.org",
      name: "Keep",
      trackingKey: "trk_keep",
      status: "selected",
      data: {},
    },
    {
      sendId: send.id,
      email: "unsub@example.org",
      name: "Unsub",
      trackingKey: "trk_unsub",
      status: "selected",
      data: {},
    },
  ];
  mock(t, db.campaignRecipient, "findMany", async () =>
    stored.filter((r) => r.status === "selected"),
  );
  mock(t, db.campaignRecipient, "updateMany", async ({ where, data }: any) => {
    for (const row of stored) {
      if (where.email?.in?.includes(row.email)) Object.assign(row, data);
    }
    return { count: 1 };
  });
  mock(t, db, "$queryRaw", async () => [{ email: "unsub@example.org" }]);
  let sentTo: string[] = [];
  mock(t, globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/v4/domains")) return mailgunDomainsResponse();
    const form = init?.body as FormData;
    sentTo = form.getAll("to").map(String);
    return Response.json({ id: "<mg-2@news.example.org>" });
  });
  await campaignSendStep(send.id);
  assert.equal(send.status, "sent");
  assert.deepEqual(sentTo, ["keep@example.org"]);
  assert.equal(stored[0]!.status, "submitted");
  assert.equal(stored[1]!.status, "suppressed");
});

test("transient Mailgun 429 rate limits retry automatically instead of stranding in review", async (t) => {
  setup(t);
  const send = sending(t, "sending");
  const stored = [
    {
      sendId: send.id,
      email: "a@example.org",
      name: "Ada",
      trackingKey: "trk_a",
      status: "selected",
      data: {},
    },
  ];
  mock(t, db.campaignRecipient, "findMany", async () =>
    stored.filter((r) => r.status === "selected"),
  );
  mock(t, globalThis, "fetch", async (url: string) => {
    if (url.includes("/v4/domains")) return mailgunDomainsResponse();
    return new Response(JSON.stringify({ message: "Too many requests" }), {
      status: 429,
      headers: { "retry-after": "15" },
    });
  });
  await campaignSendStep(send.id);
  assert.equal(send.status, "sending");
  assert.match(send.error!, /Retrying remaining batches automatically/);
  assert.equal(send.leaseUntil?.getTime(), now + 15_000);
});

test("scheduled sending waits for an opt-out scan that covers the planned time", async (t) => {
  const { sync } = setup(t);
  mock(t, db.salesforceSuppressionSync, "updateMany", async () => ({
    count: 0,
  }));
  const send = sending(t, "waiting");
  send.scheduledAt = new Date(now - 60_000);
  await campaignSendStep(send.id);
  assert.equal(send.status, "waiting");
  assert.match(send.error!, /Syncing latest Salesforce opt-outs/);
  sync.cursor = new Date(now);
  await campaignSendStep(send.id);
  assert.equal(send.status, "sending");
});

test("a delayed scheduled campaign stops if its audience snapshot expires", async (t) => {
  setup(t);
  const send = sending(t, "waiting");
  send.scheduledAt = new Date("2026-01-01T00:00:00Z");
  mock(t, db.pullRun, "findMany", async ({ select }: any) =>
    select.finishedAt
      ? [{ id: "run-1", finishedAt: new Date(now - 4 * 86_400_000) }]
      : [
          {
            orgId: "org-1",
            status: "completed",
            audience: { sourceType: "soql" },
          },
        ],
  );
  await campaignSendStep(send.id);
  assert.equal(send.status, "failed");
  assert.match(send.error!, /snapshots became stale/);
});

test("waiting campaign can be canceled without contacting Mailgun", async (t) => {
  setup(t);
  const send = sending(t, "waiting");
  send.scheduledAt = new Date("2030-12-05T22:00:00Z");
  await cancelCampaignSend(send.campaignId);
  assert.equal(send.status, "canceled");
});

test("healthy marketing proceeds from pending to sending and dispatches via Mailgun news domain", async (t) => {
  setup(t);
  const send = sending(t, "pending");
  const recipient = {
    email: "test@example.org",
    name: "Test",
    salesforceId: "003000000000000001",
    sourceRows: 1n,
    optedOut: false,
    suppressed: false,
    deliveryBlocked: false,
    audienceExcluded: false,
    fieldExcluded: false,
    manuallyExcluded: false,
    categoryMissing: false,
    preferenceExcluded: false,
    data: {},
  };
  const stored: any[] = [];
  mock(t, db, "$queryRaw", async () =>
    send.status === "pending" ? [recipient] : [],
  );
  mock(t, db.campaignRecipient, "createMany", async ({ data }: any) => {
    stored.push(...data.map((row: any) => ({ ...row, status: "selected" })));
    return { count: data.length };
  });
  mock(t, db.campaignRecipient, "findMany", async () =>
    stored.filter((r) => r.status === "selected"),
  );
  mock(t, db.campaignRecipient, "updateMany", async ({ where, data }: any) => {
    for (const row of stored) {
      if (where.email?.in?.includes(row.email)) Object.assign(row, data);
    }
    return { count: 1 };
  });
  const requests: string[] = [];
  mock(t, globalThis, "fetch", async (url: string) => {
    const parsed = new URL(url);
    assert.equal(parsed.host, "api.mailgun.net");
    requests.push(parsed.pathname);
    if (parsed.pathname === "/v4/domains") return mailgunDomainsResponse();
    if (parsed.pathname === "/v3/news.example.org/messages")
      return Response.json({ id: "<mg-3@news.example.org>" });
    assert.fail(`Unexpected request: ${parsed.pathname}`);
  });
  await campaignSendStep(send.id);
  assert.equal(send.status, "sending");
  await campaignSendStep(send.id);
  assert.equal(send.status, "sent");
  assert.equal(stored.length, 1);
  assert.deepEqual(requests, ["/v4/domains", "/v3/news.example.org/messages"]);
});

test("consent metadata outages defer a campaign without implying provider submission", async (t) => {
  setup(t);
  const send = sending(t, "sending");
  mock(t, db.salesforceSuppressionSync, "findUnique", async () => {
    throw new Error("database unavailable");
  });
  await campaignSendStep(send.id);
  assert.equal(send.status, "sending");
  assert.match(send.error!, /Waiting for consent/);
});

test("service notices do not depend on the marketing readiness gate and route via service domain", async (t) => {
  setup(t);
  const send = sending(t, "sending", true);
  mock(t, db.salesforceSuppressionSync, "findUnique", async () => {
    assert.fail("Marketing consent was read");
  });
  const stored = [
    {
      sendId: send.id,
      email: "optedout@example.org",
      name: "Sam",
      trackingKey: "trk_1",
      status: "selected",
      data: {},
    },
  ];
  mock(t, db.campaignRecipient, "findMany", async () =>
    stored.filter((r) => r.status === "selected"),
  );
  mock(t, db.campaignRecipient, "updateMany", async ({ where, data }: any) => {
    for (const row of stored) {
      if (where.email?.in?.includes(row.email)) Object.assign(row, data);
    }
    return { count: 1 };
  });
  let usedDomain = "";
  mock(t, globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/v4/domains")) return mailgunDomainsResponse();
    usedDomain = new URL(url).pathname;
    const form = init?.body as FormData;
    assert.equal(form.get("h:List-Unsubscribe"), null);
    return Response.json({ id: "<svc-1@service.example.org>" });
  });
  await campaignSendStep(send.id);
  assert.equal(send.status, "sent");
  assert.equal(usedDomain, "/v3/service.example.org/messages");
});

test("baseline confirmation records the actor and is bound to the connected org", async (t) => {
  setup(t);
  mock(
    t,
    db.salesforceSuppressionSync,
    "updateMany",
    async ({ where, data }: any) => {
      assert.equal(where.orgId, "org-1");
      assert.equal(where.enabled, true);
      assert.equal(data.baselineConfirmedBy, "user-1");
      assert.ok(data.baselineConfirmedAt instanceof Date);
      return { count: 1 };
    },
  );
  await confirmConsentBaseline(true, "user-1");
  mock(t, db.salesforceSuppressionSync, "updateMany", async () => ({
    count: 0,
  }));
  await assert.rejects(
    confirmConsentBaseline(true, "user-1"),
    /Enable opt-out sync/,
  );
});

test("Salesforce-linked Funraisin snapshots use the verified org consent baseline", async (t) => {
  const { runs } = setup(t);
  runs[0]!.audience.sourceType = "funraisin";
  assert.equal(
    (await marketingConsentReadiness(["funraisin-run"])).ready,
    true,
  );
});

test("large sends dispatch 1,000-recipient batches concurrently and isolate partial 429 retries without double-sending", async (t) => {
  setup(t);
  const send = sending(t, "sending");
  const stored = Array.from({ length: 2_500 }, (_, i) => ({
    sendId: send.id,
    email: `user${String(i).padStart(4, "0")}@example.org`,
    name: `User ${i}`,
    trackingKey: `trk_${i}`,
    status: "selected",
    data: {},
  }));
  mock(t, db.campaignRecipient, "findMany", async ({ take }: any) =>
    stored.filter((r) => r.status === "selected").slice(0, take),
  );
  mock(t, db.campaignRecipient, "updateMany", async ({ where, data }: any) => {
    const targets = new Set<string>(where.email?.in ?? []);
    let count = 0;
    for (const row of stored) {
      if (targets.has(row.email) && row.status === where.status) {
        Object.assign(row, data);
        count++;
      }
    }
    return { count };
  });

  let batchCalls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const batchSizes: number[] = [];
  mock(t, globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/v4/domains")) return mailgunDomainsResponse();
    const form = init?.body as FormData;
    const recipients = form.getAll("to").map(String);
    batchSizes.push(recipients.length);
    const callNo = ++batchCalls;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 10));
    inFlight--;
    // Rate-limit the second batch on the first wave; succeed on retry.
    if (callNo === 2) {
      return new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: { "retry-after": "20" },
      });
    }
    return Response.json({ id: `<mg-batch-${callNo}@news.example.org>` });
  });

  await campaignSendStep(send.id);
  // First wave dispatched 3 batches (1000, 1000, 500) in parallel; 1 & 3 succeeded (1500 submitted), 2 stayed selected.
  assert.deepEqual(batchSizes, [1000, 1000, 500]);
  assert.ok(
    maxInFlight >= 2,
    `expected concurrent dispatch, got ${maxInFlight}`,
  );
  assert.equal(send.status, "sending");
  assert.equal(send.leaseUntil?.getTime(), now + 20_000);
  assert.equal(stored.filter((r) => r.status === "submitted").length, 1500);
  assert.equal(stored.filter((r) => r.status === "selected").length, 1000);

  // Advance past retry lease; retry sends ONLY the 1,000 remaining selected recipients.
  send.leaseUntil = null;
  await campaignSendStep(send.id);
  assert.equal(send.status, "sent");
  assert.deepEqual(batchSizes, [1000, 1000, 500, 1000]);
  assert.equal(stored.filter((r) => r.status === "submitted").length, 2500);
});
