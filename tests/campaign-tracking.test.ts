import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { db } from "../lib/db";
import {
  classifyClickRequest,
  classifyOpenRequest,
  detectAndReclassifyClickBursts,
  instrumentCampaignHtml,
  isIpInCidr,
  parseAppleEgressCsv,
  recipientTrackingKey,
  recomputeRecipientEngagement,
} from "../lib/campaign-tracking";
import { buildMailgunRecipientVariables } from "../lib/campaign-sends";
import { receiveMailgunWebhook } from "../lib/mailgun-webhooks";

function withEnv(t: test.TestContext, values: Record<string, string>) {
  const prev = Object.fromEntries(
    Object.keys(values).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, values);
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test("recipient tracking keys are deterministic, opaque, and collision-free", (t) => {
  withEnv(t, { APP_ENCRYPTION_KEY: "a".repeat(64) });
  const a1 = recipientTrackingKey("Alice@Example.org");
  const a2 = recipientTrackingKey(" alice@example.org ");
  const b = recipientTrackingKey("bob@example.org");
  assert.equal(a1, a2);
  assert.notEqual(a1, b);
  assert.match(a1, /^[A-Za-z0-9_-]{22}$/);
  assert.doesNotMatch(a1.toLowerCase(), /alice|example/);
});

test("HTML instrumentation rewrites trackable links, tracks Funraisin URLs, preserves opt-outs, and adds 1x1 pixel", () => {
  const input = [
    "<!doctype html><html><body>",
    '<p><a href="https://mito.org.au/donate?src=email">Donate now</a></p>',
    '<p><a href="https://mito.org.au/donate?src=email"><img src="https://mito.org.au/btn.png" alt="Donate button"></a></p>',
    '<p><a href="{{{contact.FunraisinFundraisingUrl}}}">Your fundraising page</a></p>',
    '<p><a href="mailto:info@mito.org.au">Email us</a></p>',
    '<p><a href="#section">Jump</a></p>',
    '<p><a href="{{{contact.preference_url}}}">Manage preferences</a></p>',
    '<p><a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>',
    "</body></html>",
  ].join("");

  const result = instrumentCampaignHtml(
    input,
    "send_123",
    "{{{contact.tracking_id}}}",
    "https://app.mito.org.au",
  );

  assert.equal(result.links.length, 2);
  assert.equal(result.links[0]!.url, "https://mito.org.au/donate?src=email");
  assert.equal(result.links[0]!.label, "Donate now");
  assert.equal(result.links[0]!.dynamicField, null);
  assert.equal(result.links[1]!.url, "{{contact.FunraisinFundraisingUrl}}");
  assert.equal(result.links[1]!.label, "Your fundraising page");
  assert.equal(result.links[1]!.dynamicField, "FunraisinFundraisingUrl");

  // Both occurrences of the donate URL rewrite to the same link ID
  const donatePath = `https://app.mito.org.au/api/t/c/send_123/${result.links[0]!.id}/{{{contact.tracking_id}}}`;
  assert.equal(result.html.split(donatePath).length - 1, 2);

  // Unsubscribe, preferences, mailto, and anchors are never rewritten
  assert.match(result.html, /href="\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}"/);
  assert.match(result.html, /href="\{\{\{contact\.preference_url\}\}\}"/);
  assert.match(result.html, /href="mailto:info@mito\.org\.au"/);
  assert.match(result.html, /href="#section"/);

  // Open pixel injected before </body>
  assert.match(
    result.html,
    /https:\/\/app\.mito\.org\.au\/api\/t\/o\/send_123\/\{\{\{contact\.tracking_id\}\}\}\.gif/,
  );
});

test("IPv4 and IPv6 CIDR matching and Apple egress CSV parsing handle Apple MPP ranges", () => {
  assert.equal(isIpInCidr("17.58.100.42", "17.0.0.0/8"), true);
  assert.equal(isIpInCidr("::ffff:17.58.100.42", "17.0.0.0/8"), true);
  assert.equal(isIpInCidr("18.58.100.42", "17.0.0.0/8"), false);
  assert.equal(isIpInCidr("104.28.42.19", "104.28.0.0/16"), true);
  assert.equal(isIpInCidr("2620:149:a44:200::12", "2620:149::/32"), true);
  assert.equal(isIpInCidr("2606:4700::1", "2620:149::/32"), false);

  const cidrs = parseAppleEgressCsv(
    [
      "# Apple egress ranges",
      "104.28.14.0/24,AU,AU-NSW,Sydney,",
      "2a09:bac0:100::/48,AU,AU-NSW,Sydney,",
      "invalid-line,AU,,,",
      "104.28.14.0/24,AU,AU-NSW,Sydney,",
    ].join("\n"),
  );
  assert.deepEqual(cidrs, ["104.28.14.0/24", "2a09:bac0:100::/48"]);
});

test("open classifier separates Apple MPP and security bots from genuine human opens including Gmail/Yahoo proxies", () => {
  const sentAt = new Date("2026-12-06T00:00:00.000Z");
  const later = new Date("2026-12-06T00:05:00.000Z");

  // Apple MPP: bare Mozilla/5.0 UA
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent: "Mozilla/5.0",
      ip: "203.0.113.10",
      headers: new Headers(),
      sentAt,
      occurredAt: later,
    }).classification,
    "apple_mpp",
  );

  // Apple MPP: Apple 17.0.0.0/8 IP even with Safari-like UA
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      ip: "17.248.140.12",
      headers: new Headers(),
      sentAt,
      occurredAt: later,
    }).reason,
    "apple_ip",
  );

  // Apple MPP: iCloud Private Relay egress IP on open pixel
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15",
      ip: "104.28.42.19",
      headers: new Headers(),
      sentAt,
      occurredAt: later,
    }).reason,
    "apple_private_relay",
  );

  // Gmail GoogleImageProxy and YahooMailProxy fetch on real user open -> human
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)",
      ip: "66.249.84.10",
      headers: new Headers(),
      sentAt,
      occurredAt: later,
    }).classification,
    "human",
  );

  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (compatible; YahooMailProxy; +http://help.yahoo.com)",
      ip: "74.6.131.50",
      headers: new Headers(),
      sentAt,
      occurredAt: later,
    }).classification,
    "human",
  );

  // Prefetch header -> prefetch
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/131.0",
      ip: "203.0.113.20",
      headers: new Headers({ "sec-purpose": "prefetch" }),
      sentAt,
      occurredAt: later,
    }).classification,
    "prefetch",
  );

  // Instant open < 3s after delivery -> bot_scanner
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
      ip: "203.0.113.20",
      headers: new Headers(),
      deliveredAt: sentAt,
      occurredAt: new Date(sentAt.getTime() + 1200),
    }).reason,
    "instant_open",
  );

  // Security scanner UA -> bot_scanner
  assert.equal(
    classifyOpenRequest({
      method: "GET",
      userAgent: "Proofpoint-URLDefense/1.0",
      ip: "203.0.113.30",
      headers: new Headers(),
      sentAt,
      occurredAt: later,
    }).classification,
    "bot_scanner",
  );
});

test("click classifier filters security bots and instant clicks while preserving real iCloud Private Relay Safari clicks", () => {
  const deliveredAt = new Date("2026-12-06T00:00:00.000Z");
  const later = new Date("2026-12-06T00:02:00.000Z");

  // Real human clicking in Safari over iCloud Private Relay MUST stay human
  assert.equal(
    classifyClickRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      ip: "104.28.42.19",
      headers: new Headers(),
      deliveredAt,
      occurredAt: later,
    }).classification,
    "human",
  );

  // Instant post-delivery click (< 3s) -> bot_scanner
  assert.equal(
    classifyClickRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      ip: "203.0.113.10",
      headers: new Headers(),
      deliveredAt,
      occurredAt: new Date(deliveredAt.getTime() + 800),
    }).reason,
    "instant_click",
  );

  // HEAD link checker -> bot_scanner
  assert.equal(
    classifyClickRequest({
      method: "HEAD",
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36",
      ip: "203.0.113.10",
      headers: new Headers(),
      deliveredAt,
      occurredAt: later,
    }).reason,
    "head_request",
  );

  // Bare Mozilla/5.0 click -> bot_scanner
  assert.equal(
    classifyClickRequest({
      method: "GET",
      userAgent: "Mozilla/5.0",
      ip: "203.0.113.10",
      headers: new Headers(),
      deliveredAt,
      occurredAt: later,
    }).reason,
    "generic_or_missing_ua",
  );
});

test("multi-link burst retroactively reclassifies stealth scanner clicks and Confirmed-Open-via-Click upgrades Apple MPP recipients", async (t) => {
  const originalFindMany = db.campaignTrackingEvent.findMany;
  const originalUpdateMany = db.campaignTrackingEvent.updateMany;
  const originalRecipientUpdate = db.campaignRecipient.update;

  const t0 = new Date("2026-12-06T01:00:00.000Z");
  const t1 = new Date("2026-12-06T01:00:00.600Z");
  let reclassifiedIds: string[] = [];

  db.campaignTrackingEvent.findMany = (async (args: any) => {
    if (args?.where?.email) {
      return [
        { id: "ev1", linkId: "linkA", occurredAt: t0 },
        { id: "ev2", linkId: "linkB", occurredAt: t1 },
      ];
    }
    return [];
  }) as typeof originalFindMany;
  db.campaignTrackingEvent.updateMany = (async (args: any) => {
    reclassifiedIds = args.where.id.in;
    return { count: reclassifiedIds.length };
  }) as typeof originalUpdateMany;

  t.after(() => {
    db.campaignTrackingEvent.findMany = originalFindMany;
    db.campaignTrackingEvent.updateMany = originalUpdateMany;
    db.campaignRecipient.update = originalRecipientUpdate;
  });

  const affected = await detectAndReclassifyClickBursts(
    "send_1",
    "corp@example.org",
    "iphash1",
    t1,
  );
  assert.deepEqual(affected, ["corp@example.org"]);
  assert.deepEqual(reclassifiedIds, ["ev1", "ev2"]);

  // Now verify Constant Contact Confirmed-Open-via-Click rule:
  // Recipient had an Apple MPP proxy open at t0, then a genuine human click at t1.
  let savedUpdate: any;
  db.campaignTrackingEvent.findMany = (async () => [
    { kind: "open", classification: "apple_mpp", occurredAt: t0 },
    { kind: "click", classification: "human", occurredAt: t1 },
  ]) as typeof originalFindMany;
  db.campaignRecipient.update = (async (args: any) => {
    savedUpdate = args.data;
    return args.data;
  }) as typeof originalRecipientUpdate;

  await recomputeRecipientEngagement("send_1", "appleuser@example.org");
  assert.deepEqual(savedUpdate.openedAt, t1);
  assert.equal(savedUpdate.openSource, "inferred_click");
  assert.equal(savedUpdate.openCount, 0);
  assert.equal(savedUpdate.proxyOpenCount, 1);
  assert.equal(savedUpdate.clickCount, 1);
});

test("Mailgun recipient variables include Tracking ID and Preference URL", async (t) => {
  withEnv(t, {
    APP_ENCRYPTION_KEY: "a".repeat(64),
    APP_URL: "http://localhost:3000",
  });
  const vars = buildMailgunRecipientVariables(
    { email: "sam@example.org", name: "Sam Smith" },
    [],
    "send_1",
    false,
  );
  assert.equal(vars.tracking_id, recipientTrackingKey("sam@example.org"));
  assert.match(vars.preference_url, /manage-email-preferences/);
  assert.match(vars.one_click_unsubscribe_url, /email-preferences\/one-click/);
});

test("Mailgun email webhooks update delivery, permanent bounce + suppression, and keep unverified provider opens out of human open totals", async (t) => {
  const signingKey = "0123456789abcdef0123456789abcdef";
  const now = Date.parse("2026-12-06T04:00:00.000Z");

  function sign(token: string, eventData: Record<string, unknown>) {
    const timestamp = String(Math.floor(now / 1000));
    const sig = createHmac("sha256", signingKey)
      .update(`${timestamp}${token}`)
      .digest("hex");
    return JSON.stringify({
      signature: { timestamp, token, signature: sig },
      "event-data": eventData,
    });
  }

  const originalRecipFind = db.campaignRecipient.findUnique;
  const originalRecipUpdate = db.campaignRecipient.update;
  const originalEventCreateMany = db.campaignTrackingEvent.createMany;
  const originalEventFindMany = db.campaignTrackingEvent.findMany;
  const originalSupEventCreate = db.suppressionEvent.createMany;
  const originalSupCreateMany = db.suppression.createMany;
  const originalSupUpdateMany = db.suppression.updateMany;
  const originalTx = db.$transaction;

  const updates: any[] = [];
  const createdEvents: any[] = [];
  const createdSuppressions: any[] = [];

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
      finishedAt: new Date("2026-12-06T03:00:00.000Z"),
      createdAt: new Date("2026-12-06T03:00:00.000Z"),
    },
  })) as unknown as typeof originalRecipFind;
  db.campaignRecipient.update = (async (args: any) => {
    updates.push(args.data);
    return args.data;
  }) as typeof originalRecipUpdate;
  db.campaignTrackingEvent.createMany = (async (args: any) => {
    createdEvents.push(...args.data);
    return { count: args.data.length };
  }) as typeof originalEventCreateMany;
  db.campaignTrackingEvent.findMany = (async () =>
    createdEvents.map((e) => ({
      kind: e.kind,
      classification: e.classification,
      occurredAt: e.occurredAt,
    }))) as typeof originalEventFindMany;
  db.suppressionEvent.createMany = (async () => ({
    count: 1,
  })) as unknown as typeof originalSupEventCreate;
  db.suppression.createMany = (async (args: any) => {
    createdSuppressions.push(...args.data);
    return { count: args.data.length };
  }) as unknown as typeof originalSupCreateMany;
  db.suppression.updateMany = (async () => ({
    count: 0,
  })) as unknown as typeof originalSupUpdateMany;
  db.$transaction = (async (fn: any) => fn(db)) as typeof originalTx;

  t.after(() => {
    db.campaignRecipient.findUnique = originalRecipFind;
    db.campaignRecipient.update = originalRecipUpdate;
    db.campaignTrackingEvent.createMany = originalEventCreateMany;
    db.campaignTrackingEvent.findMany = originalEventFindMany;
    db.suppressionEvent.createMany = originalSupEventCreate;
    db.suppression.createMany = originalSupCreateMany;
    db.suppression.updateMany = originalSupUpdateMany;
    db.$transaction = originalTx;
  });

  // 1. delivered
  await receiveMailgunWebhook(
    sign("tok_deliv", {
      id: "ev_deliv",
      event: "delivered",
      timestamp: now / 1000 - 60,
      recipient: "donor@example.org",
      "user-variables": { send_id: "send_1" },
    }),
    signingKey,
    now,
  );
  assert.equal(updates[0].status, "delivered");
  assert.ok(updates[0].deliveredAt instanceof Date);

  // 2. opened from Mailgun (lacks verified first-party pixel -> must NOT inflate human openedAt)
  await receiveMailgunWebhook(
    sign("tok_open", {
      id: "ev_open",
      event: "opened",
      timestamp: now / 1000 - 30,
      recipient: "donor@example.org",
      "user-variables": { send_id: "send_1" },
    }),
    signingKey,
    now,
  );
  assert.equal(createdEvents[0].classification, "unverified_provider");
  assert.equal(updates[1].openedAt, null);
  assert.equal(updates[1].proxyOpenCount, 1);

  // 3. permanent failure (hard bounce) updates recipient AND writes local hard_bounce suppression
  await receiveMailgunWebhook(
    sign("tok_bounce", {
      id: "ev_bounce",
      event: "failed",
      severity: "permanent",
      reason: "bounce",
      timestamp: now / 1000 - 20,
      recipient: "donor@example.org",
      "user-variables": { send_id: "send_1" },
      "delivery-status": { message: "Mailbox does not exist" },
    }),
    signingKey,
    now,
  );
  assert.equal(updates[2].status, "bounced");
  assert.equal(updates[2].bounceType, "Permanent");
  assert.equal(updates[2].bounceDetail, "Mailbox does not exist");
  assert.equal(createdSuppressions[0].email, "donor@example.org");
  assert.equal(createdSuppressions[0].kind, "hard_bounce");
});
