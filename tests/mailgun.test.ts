import assert from "node:assert/strict";
import test from "node:test";
import { prepareMailgunHtml } from "../lib/campaign-sends";
import { instrumentCampaignHtml } from "../lib/campaign-tracking";
import {
  domainMatchesFrom,
  mailgunStatus,
  resolveMailgunSendingDomain,
  sendMailgunBatch,
  sendMailgunMessage,
} from "../lib/mailgun";

test("Mailgun status lists domains via Basic auth without exposing the key", async () => {
  let called = false;
  const request = (async (
    url: string | URL | Request,
    options?: RequestInit,
  ) => {
    called = true;
    assert.equal(url, "https://api.mailgun.net/v4/domains?limit=100");
    assert.equal(
      (options?.headers as Record<string, string>).Authorization,
      `Basic ${Buffer.from("api:mg_test").toString("base64")}`,
    );
    return Response.json({
      total_count: 2,
      items: [
        { name: "news.mito.org.au", state: "active", is_disabled: false },
        { name: "service.mito.org.au", state: "active", is_disabled: false },
      ],
    });
  }) as typeof fetch;

  assert.deepEqual(await mailgunStatus("", request), {
    configured: false,
    domains: [],
    hasMore: false,
  });
  assert.equal(called, false);
  assert.deepEqual(await mailgunStatus("mg_test", request), {
    configured: true,
    domains: [
      { name: "news.mito.org.au", status: "verified", sending: true },
      { name: "service.mito.org.au", status: "verified", sending: true },
    ],
    hasMore: false,
  });
  await assert.rejects(
    mailgunStatus(
      "mg_test",
      (async () => new Response(null, { status: 401 })) as typeof fetch,
    ),
    /rejected the API key/,
  );
});

test("resolveMailgunSendingDomain routes marketing to news.* and service to service.* while staying DMARC-aligned", () => {
  const domains = [
    { name: "news.mito.org.au", status: "verified", sending: true },
    { name: "service.mito.org.au", status: "verified", sending: true },
    { name: "news.bloodylongwalk.com.au", status: "verified", sending: true },
  ];
  assert.equal(domainMatchesFrom("news.mito.org.au", "mito.org.au"), true);
  assert.equal(domainMatchesFrom("mito.org.au", "mito.org.au"), true);
  assert.equal(domainMatchesFrom("other.org.au", "mito.org.au"), false);
  assert.equal(
    resolveMailgunSendingDomain(
      "communications@mito.org.au",
      "marketing",
      domains,
      {},
    ),
    "news.mito.org.au",
  );
  assert.equal(
    resolveMailgunSendingDomain(
      "communications@mito.org.au",
      "service",
      domains,
      {},
    ),
    "service.mito.org.au",
  );
  assert.equal(
    resolveMailgunSendingDomain(
      "bloodylongwalk@bloodylongwalk.com.au",
      "marketing",
      domains,
      {},
    ),
    "news.bloodylongwalk.com.au",
  );
  assert.equal(
    resolveMailgunSendingDomain(
      "team@unverified.org",
      "marketing",
      domains,
      {},
    ),
    null,
  );
});

test("Mailgun batch sends serialize recipient-variables, custom headers, and metadata cleanly", async () => {
  let capturedForm: FormData | null = null;
  let capturedUrl = "";
  const request = (async (
    url: string | URL | Request,
    options?: RequestInit,
  ) => {
    capturedUrl = String(url);
    capturedForm = options?.body as FormData;
    return Response.json({ id: "<batch-1@news.mito.org.au>" });
  }) as typeof fetch;

  const result = await sendMailgunBatch(
    {
      domain: "news.mito.org.au",
      from: "Mito Foundation <communications@mito.org.au>",
      subject: "Appeal update",
      html: "<p>Hello %recipient.first_name%</p>",
      replyTo: "communications@mito.org.au",
      headers: {
        "List-Unsubscribe": "<%recipient.one_click_unsubscribe_url%>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      variables: { send_id: "send_1" },
      tags: ["marketing", "send:send_1"],
      recipients: [
        {
          email: "sam@example.org",
          variables: {
            first_name: "Sam",
            one_click_unsubscribe_url: "https://app.example/one-click?token=1",
          },
        },
        {
          email: "pat@example.org",
          variables: {
            first_name: "Pat",
            one_click_unsubscribe_url: "https://app.example/one-click?token=2",
          },
        },
      ],
    },
    "mg_test",
    request,
  );

  assert.equal(result.id, "<batch-1@news.mito.org.au>");
  assert.equal(
    capturedUrl,
    "https://api.mailgun.net/v3/news.mito.org.au/messages",
  );
  assert.deepEqual(capturedForm!.getAll("to"), [
    "sam@example.org",
    "pat@example.org",
  ]);
  assert.equal(capturedForm!.get("h:Reply-To"), "communications@mito.org.au");
  assert.equal(
    capturedForm!.get("h:List-Unsubscribe-Post"),
    "List-Unsubscribe=One-Click",
  );
  assert.equal(capturedForm!.get("v:send_id"), "send_1");
  assert.equal(capturedForm!.get("o:tracking-opens"), "no");
  assert.equal(capturedForm!.get("o:tracking-clicks"), "no");
  assert.equal(capturedForm!.get("o:testmode"), null);
  assert.deepEqual(
    JSON.parse(String(capturedForm!.get("recipient-variables"))),
    {
      "sam@example.org": {
        first_name: "Sam",
        one_click_unsubscribe_url: "https://app.example/one-click?token=1",
      },
      "pat@example.org": {
        first_name: "Pat",
        one_click_unsubscribe_url: "https://app.example/one-click?token=2",
      },
    },
  );

  await sendMailgunBatch(
    {
      domain: "news.mito.org.au",
      from: "Mito Foundation <communications@mito.org.au>",
      subject: "Probe",
      html: "<p>Hello</p>",
      replyTo: "communications@mito.org.au",
      testMode: true,
      recipients: [{ email: "sam@example.org", variables: {} }],
    },
    "mg_test",
    request,
  );
  assert.equal(capturedForm!.get("o:testmode"), "yes");

  await assert.rejects(
    sendMailgunBatch(
      {
        domain: "news.mito.org.au",
        from: "a@mito.org.au",
        subject: "Empty",
        html: "<p>x</p>",
        replyTo: "a@mito.org.au",
        recipients: [],
      },
      "mg_test",
      request,
    ),
    /1–1,000 recipients/,
  );
});

test("Mailgun single message sends through the requested domain", async () => {
  const request = (async (
    url: string | URL | Request,
    options?: RequestInit,
  ) => {
    assert.equal(
      url,
      "https://api.mailgun.net/v3/service.mito.org.au/messages",
    );
    const form = options?.body as FormData;
    assert.equal(form.get("to"), "person@example.org");
    assert.equal(form.get("o:tracking"), "no");
    return Response.json({ id: "<msg-1@service.mito.org.au>" });
  }) as typeof fetch;

  assert.deepEqual(
    await sendMailgunMessage(
      {
        domain: "service.mito.org.au",
        from: "MitoNews <noreply@mito.org.au>",
        to: "person@example.org",
        subject: "Reset password",
        html: "<p>Link</p>",
      },
      "mg_test",
      request,
    ),
    { id: "<msg-1@service.mito.org.au>" },
  );
});

test("first-party tracking instrumentation handles Mailgun placeholders, Funraisin links, and preference links", () => {
  const prepared = prepareMailgunHtml(
    '<html><body><a href="https://mito.org.au/donate">Donate</a><a href="{{contact.FunraisinFundraisingUrl}}">Fundraise</a><a href="{{unsubscribe_url}}">Preferences</a></body></html>',
    { serviceNotice: false },
  );
  const instrumented = instrumentCampaignHtml(
    prepared.html,
    "send_42",
    "%recipient.tracking_id%",
    "https://app.mito.org.au",
  );
  assert.equal(instrumented.links.length, 2);
  assert.equal(instrumented.links[0].url, "https://mito.org.au/donate");
  assert.equal(instrumented.links[1].dynamicField, "FunraisinFundraisingUrl");
  assert.match(
    instrumented.html,
    /https:\/\/app\.mito\.org\.au\/api\/t\/c\/send_42\/[^/]+\/%recipient\.tracking_id%/,
  );
  assert.match(
    instrumented.html,
    /https:\/\/app\.mito\.org\.au\/api\/t\/o\/send_42\/%recipient\.tracking_id%\.gif/,
  );
  // Preference center link must never be rewritten into a click tracker.
  assert.match(instrumented.html, /href="%recipient\.preference_url%"/);
});

test("Mailgun webhooks handle spam complaints, temporary failures, and never downgrade permanent blocks", async (t) => {
  const { createHmac } = await import("node:crypto");
  const { db } = await import("../lib/db");
  const { receiveMailgunWebhook } = await import("../lib/mailgun-webhooks");

  const signingKey = "mailgun-test-signing-key-abcdef";
  const now = Date.parse("2026-12-11T05:00:00.000Z");
  const sign = (token: string, eventData: Record<string, unknown>) => {
    const timestamp = String(Math.floor(now / 1000));
    const sig = createHmac("sha256", signingKey)
      .update(`${timestamp}${token}`)
      .digest("hex");
    return JSON.stringify({
      signature: { timestamp, token, signature: sig },
      "event-data": eventData,
    });
  };

  const origRecipFind = db.campaignRecipient.findUnique;
  const origRecipUpdate = db.campaignRecipient.update;
  const origSupCreateMany = db.suppression.createMany;
  const origSupUpdateMany = db.suppression.updateMany;
  const origSupEv = db.suppressionEvent.createMany;
  const origTx = db.$transaction;

  const supStore = new Map<
    string,
    { email: string; kind: string; revision: number }
  >();
  const recipUpdates: any[] = [];

  db.campaignRecipient.findUnique = (async () => ({
    sendId: "send_1",
    email: "donor@example.org",
    status: "submitted",
    deliveredAt: null,
    bouncedAt: null,
    complainedAt: null,
    proxyOpenedAt: null,
    send: {
      id: "send_1",
      campaignId: "camp_1",
      subject: "Appeal",
      finishedAt: new Date(now - 3600_000),
      createdAt: new Date(now - 3600_000),
    },
  })) as unknown as typeof origRecipFind;
  db.campaignRecipient.update = (async (args: any) => {
    recipUpdates.push(args.data);
    return args.data;
  }) as typeof origRecipUpdate;
  db.suppression.createMany = (async ({ data }: any) => {
    let count = 0;
    for (const item of data) {
      if (!supStore.has(item.email)) {
        supStore.set(item.email, {
          email: item.email,
          kind: item.kind,
          revision: 0,
        });
        count++;
      }
    }
    return { count };
  }) as unknown as typeof origSupCreateMany;
  db.suppression.updateMany = (async ({ where, data }: any) => {
    const row = supStore.get(where.email);
    if (!row) return { count: 0 };
    if (where.kind?.in && !where.kind.in.includes(row.kind))
      return { count: 0 };
    if (data.kind) row.kind = data.kind;
    row.revision += 1;
    return { count: 1 };
  }) as unknown as typeof origSupUpdateMany;
  db.suppressionEvent.createMany = (async () => ({
    count: 1,
  })) as unknown as typeof origSupEv;
  db.$transaction = (async (fn: any) => fn(db)) as typeof origTx;

  t.after(() => {
    db.campaignRecipient.findUnique = origRecipFind;
    db.campaignRecipient.update = origRecipUpdate;
    db.suppression.createMany = origSupCreateMany;
    db.suppression.updateMany = origSupUpdateMany;
    db.suppressionEvent.createMany = origSupEv;
    db.$transaction = origTx;
  });

  // 1. Temporary failure marks delayed and does NOT create a suppression
  await receiveMailgunWebhook(
    sign("tok_temp", {
      id: "ev_temp",
      event: "failed",
      severity: "temporary",
      timestamp: now / 1000,
      recipient: "donor@example.org",
      "user-variables": { send_id: "send_1" },
    }),
    signingKey,
    now,
  );
  assert.equal(recipUpdates[0].status, "delayed");
  assert.equal(supStore.size, 0);

  // 2. Spam complaint marks complained AND writes a complaint suppression
  await receiveMailgunWebhook(
    sign("tok_comp", {
      id: "ev_comp",
      event: "complained",
      timestamp: now / 1000,
      recipient: "donor@example.org",
      "user-variables": { send_id: "send_1" },
    }),
    signingKey,
    now,
  );
  assert.equal(recipUpdates[1].status, "complained");
  assert.equal(supStore.get("donor@example.org")?.kind, "complaint");

  // 3. Subsequent unsubscribe webhook must NOT downgrade complaint back to global_unsubscribe
  await receiveMailgunWebhook(
    sign("tok_unsub", {
      id: "ev_unsub",
      event: "unsubscribed",
      timestamp: now / 1000,
      recipient: "donor@example.org",
      "user-variables": { send_id: "send_1" },
    }),
    signingKey,
    now,
  );
  assert.equal(supStore.get("donor@example.org")?.kind, "complaint");

  // 4. Parallel unsubscribe + hard_bounce + complaint for the same address never collides
  supStore.clear();
  const parallelResults = await Promise.all([
    receiveMailgunWebhook(
      sign("tok_p1", {
        id: "ev_p1",
        event: "unsubscribed",
        timestamp: now / 1000,
        recipient: "alice@example.com",
      }),
      signingKey,
      now,
    ),
    receiveMailgunWebhook(
      sign("tok_p2", {
        id: "ev_p2",
        event: "failed",
        severity: "permanent",
        reason: "bounce",
        timestamp: now / 1000,
        recipient: "alice@example.com",
      }),
      signingKey,
      now,
    ),
    receiveMailgunWebhook(
      sign("tok_p3", {
        id: "ev_p3",
        event: "complained",
        timestamp: now / 1000,
        recipient: "alice@example.com",
      }),
      signingKey,
      now,
    ),
  ]);
  assert.equal(
    parallelResults.every((r) => r.received === true),
    true,
  );
  assert.ok(
    ["hard_bounce", "complaint"].includes(
      supStore.get("alice@example.com")?.kind ?? "",
    ),
  );
});

test("RFC 8058 one-click route unsubscribes on POST and redirects safely on GET without unsubscribing", async (t) => {
  const prevKey = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  const { NextRequest } = await import("next/server");
  const { GET, POST } =
    await import("../app/api/email-preferences/one-click/route");
  const { oneClickUnsubscribeUrl } = await import("../lib/preferences");
  const { db } = await import("../lib/db");

  const origTx = db.$transaction;
  const origCat = db.preferenceCategory.findMany;
  const origChoice = db.categoryPreference.findMany;
  const origSup = db.suppression.findUnique;
  const origPerson = db.person.findFirst;
  const origPrefEv = db.preferenceEvent.findFirst;
  const origRecipUpdateMany = db.campaignRecipient.updateMany;

  let unsubWrites = 0;
  db.$transaction = (async (fn: any) =>
    fn({
      suppression: {
        upsert: async () => {
          unsubWrites++;
        },
      },
      suppressionEvent: { create: async () => ({}) },
      preferenceEvent: { create: async () => ({}) },
    })) as typeof origTx;
  db.preferenceCategory.findMany =
    (async () => []) as unknown as typeof origCat;
  db.categoryPreference.findMany =
    (async () => []) as unknown as typeof origChoice;
  db.suppression.findUnique = (async () => ({
    kind: "global_unsubscribe",
  })) as unknown as typeof origSup;
  db.person.findFirst = (async () => null) as unknown as typeof origPerson;
  db.preferenceEvent.findFirst = (async () =>
    null) as unknown as typeof origPrefEv;
  db.campaignRecipient.updateMany = (async () => ({
    count: 1,
  })) as unknown as typeof origRecipUpdateMany;

  t.after(() => {
    if (prevKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = prevKey;
    db.$transaction = origTx;
    db.preferenceCategory.findMany = origCat;
    db.categoryPreference.findMany = origChoice;
    db.suppression.findUnique = origSup;
    db.person.findFirst = origPerson;
    db.preferenceEvent.findFirst = origPrefEv;
    db.campaignRecipient.updateMany = origRecipUpdateMany;
  });

  const url = oneClickUnsubscribeUrl("donor@example.org", "send_99");
  // GET must redirect to preference center and NEVER unsubscribe
  const getRes = await GET(new NextRequest(url, { method: "GET" }));
  assert.equal(getRes.status, 302);
  assert.match(
    getRes.headers.get("location") ?? "",
    /\/manage-email-preferences\?token=/,
  );
  assert.equal(unsubWrites, 0);

  // POST executes the one-click unsubscribe
  const postRes = await POST(
    new NextRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
  );
  assert.equal(postRes.status, 200);
  assert.equal(unsubWrites, 1);
});
