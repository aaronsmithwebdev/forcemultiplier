import assert from "node:assert/strict";
import test from "node:test";
import {
  JOURNEY_BLUEPRINTS,
  validateJourneyGraph,
  type JourneyStep,
  type JourneyTrigger,
} from "../lib/journeys/schema";
import {
  addDuration,
  localDateTimeToUtc,
  nextAllowedSendTime,
  resolveWaitUntilDate,
} from "../lib/journeys/time";
import {
  contactMirrorRuleSql,
  evaluateContactMirrorRules,
} from "../lib/journeys/rules";
import { instrumentJourneyHtml } from "../lib/journeys/tracking";
import { isChannelSupported } from "../lib/journeys/channels";

process.env.APP_URL = "https://mitonews.example.org";

test("all built-in journey blueprints have valid acyclic graphs and matching email specs", () => {
  for (const bp of JOURNEY_BLUEPRINTS) {
    const issues = validateJourneyGraph(bp.entryStepId, bp.steps, {
      requirePublishable: false,
      trigger: bp.trigger,
    });
    const errors = issues.filter((i) => i.level === "error");
    assert.equal(
      errors.length,
      0,
      `Blueprint ${bp.id} had errors: ${errors.map((e) => e.message).join("; ")}`,
    );
    const emailStepIds = bp.steps
      .filter((s) => s.type === "send_email")
      .map((s) => s.id);
    const specIds = bp.emails.map((e) => e.stepId);
    assert.deepEqual(new Set(specIds), new Set(emailStepIds));
  }
});

test("validateJourneyGraph detects cycles, missing targets, and publish requirements", () => {
  const cyclic: JourneyStep[] = [
    { id: "a", type: "send_email", label: "Email A", nextStepId: "b" },
    {
      id: "b",
      type: "wait_duration",
      label: "Wait",
      amount: 1,
      unit: "days",
      respectSendWindow: true,
      nextStepId: "a",
    },
  ];
  const cycleIssues = validateJourneyGraph("a", cyclic);
  assert.ok(
    cycleIssues.some((i) => i.level === "error" && /loop/i.test(i.message)),
  );

  const noEmail: JourneyStep[] = [
    {
      id: "w1",
      type: "wait_duration",
      label: "Wait",
      amount: 2,
      unit: "hours",
      respectSendWindow: false,
      nextStepId: null,
    },
  ];
  const publishIssues = validateJourneyGraph("w1", noEmail, {
    requirePublishable: true,
    trigger: { type: "audience", audienceId: "", mode: "ongoing" },
  });
  assert.ok(
    publishIssues.some((i) => /Audience/i.test(i.message)),
    "missing audience should block publish",
  );
  assert.ok(
    publishIssues.some((i) => /Send Email/i.test(i.message)),
    "missing send_email should block publish",
  );

  const validBranch: JourneyStep[] = [
    { id: "e1", type: "send_email", label: "Welcome", nextStepId: "s1" },
    {
      id: "s1",
      type: "condition_split",
      label: "Opened?",
      condition: {
        kind: "prior_email_engagement",
        stepId: "e1",
        event: "opened",
        includeAppleMpp: false,
      },
      yesStepId: "e2",
      noStepId: "x1",
    },
    { id: "e2", type: "send_email", label: "Follow-up", nextStepId: null },
    { id: "x1", type: "exit", label: "Done", reason: "No open" },
  ];
  const trigger: JourneyTrigger = {
    type: "campaign_engagement",
    campaignId: "camp_123",
    event: "clicked",
    linkUrl: null,
    includeAppleMpp: false,
    enrollExisting: false,
  };
  const okIssues = validateJourneyGraph("e1", validBranch, {
    requirePublishable: true,
    trigger,
  });
  assert.equal(okIssues.filter((i) => i.level === "error").length, 0);
});

test("nextAllowedSendTime enforces Australia/Sydney weekday quiet hours and DST", () => {
  const window = {
    enabled: true,
    timeZone: "Australia/Sydney",
    daysOfWeek: [1, 2, 3, 4, 5], // Mon-Fri
    startHour: 8,
    endHour: 19,
  };

  // Saturday 2026-07-04 10:00 AEST (UTC+10 -> 00:00Z) should roll to Monday 2026-07-06 08:00 AEST (Sunday 22:00Z)
  const saturdayMorning = new Date("2026-07-04T00:00:00.000Z");
  const rolled = nextAllowedSendTime(saturdayMorning, window);
  assert.equal(rolled.toISOString(), "2026-07-05T22:00:00.000Z");

  // Already inside window: Monday 2026-07-06 10:30 AEST (00:30Z) stays unchanged.
  const mondayMorning = new Date("2026-07-06T00:30:00.000Z");
  assert.equal(
    nextAllowedSendTime(mondayMorning, window).toISOString(),
    mondayMorning.toISOString(),
  );

  // Summer AEDT (UTC+11): Friday 2026-12-18 20:00 AEDT (09:00Z) rolls to Monday 2026-12-21 08:00 AEDT (Sunday 21:00Z)
  const fridayNightSummer = new Date("2026-12-18T09:00:00.000Z");
  const mondaySummer = nextAllowedSendTime(fridayNightSummer, window);
  assert.equal(mondaySummer.toISOString(), "2026-12-20T21:00:00.000Z");

  // Disabled window returns candidate unchanged.
  assert.equal(
    nextAllowedSendTime(saturdayMorning, {
      ...window,
      enabled: false,
    }).toISOString(),
    saturdayMorning.toISOString(),
  );
});

test("addDuration and resolveWaitUntilDate compute fixed and event-relative schedules", () => {
  const base = new Date("2026-07-01T00:00:00.000Z");
  assert.equal(
    addDuration(base, 3, "days").toISOString(),
    "2026-07-04T00:00:00.000Z",
  );
  assert.equal(
    addDuration(base, 2, "weeks").toISOString(),
    "2026-07-15T00:00:00.000Z",
  );

  // 7 days before 2026-07-20 at 09:00 Australia/Sydney (AEST UTC+10) => 2026-07-12T23:00:00.000Z
  const relative = resolveWaitUntilDate(
    {
      mode: "event_relative",
      relativeDays: -7,
      localTime: "09:00",
      timeZone: "Australia/Sydney",
    },
    { eventDate: "2026-07-20" },
    "Australia/Sydney",
    base,
  );
  assert.equal(relative.toISOString(), "2026-07-12T23:00:00.000Z");

  // Past target date resumes immediately at `now`.
  const past = resolveWaitUntilDate(
    {
      mode: "fixed",
      fixedDate: "2026-06-01",
      localTime: "09:00",
      timeZone: "Australia/Sydney",
    },
    {},
    "Australia/Sydney",
    base,
  );
  assert.equal(past.toISOString(), base.toISOString());

  // localDateTimeToUtc handles normal timestamps accurately.
  assert.equal(
    localDateTimeToUtc(2026, 7, 13, 9, 0, "Australia/Sydney").toISOString(),
    "2026-07-12T23:00:00.000Z",
  );
});

test("ContactMirror rules evaluate custom fields, core fields, and nested groups", () => {
  const contact = {
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.org",
    optedOut: false,
    extraFields: {
      Donor_Tier__c: "Regular",
      Total_Donations__c: 250.5,
      Interests__c: "Research;Events;Walks",
      Notes__c: "",
    },
  };

  const rules = {
    conjunction: "AND" as const,
    items: [
      {
        field: "Donor_Tier__c",
        type: "picklist",
        operator: "eq",
        value: "regular",
        conjunction: "AND" as const,
      },
      {
        field: "Total_Donations__c",
        type: "currency",
        operator: "gte",
        value: "100",
        conjunction: "AND" as const,
      },
      {
        field: "Interests__c",
        type: "multipicklist",
        operator: "includes",
        value: "events",
        conjunction: "AND" as const,
      },
      {
        field: "Notes__c",
        type: "string",
        operator: "is_null",
        value: "",
        conjunction: "AND" as const,
      },
    ],
  };

  assert.equal(evaluateContactMirrorRules(contact, rules), true);
  assert.equal(
    evaluateContactMirrorRules(
      {
        ...contact,
        extraFields: { ...contact.extraFields, Total_Donations__c: 50 },
      },
      rules,
    ),
    false,
  );

  // SQL builder generates parameterized query fragment without throwing.
  const sql = contactMirrorRuleSql(rules, "c");
  assert.ok(sql !== null);
  assert.ok(sql.sql.includes('"extraFields"'));
});

test("instrumentJourneyHtml rewrites tracked links, preserves preference links, and adds pixel", () => {
  const input = `<html><body>
    <a href="https://mito.org.au/donate">Donate now</a>
    <a href="{{contact.FunraisinFundraisingUrl}}">My page</a>
    <a href="https://mitonews.example.org/manage-email-preferences?token=abc">Preferences</a>
  </body></html>`;

  const out = instrumentJourneyHtml(
    input,
    "ver_1",
    "email_1",
    "deliv_1",
    "tkey_1",
  );

  assert.equal(out.links.length, 2);
  assert.equal(out.links[0]!.url, "https://mito.org.au/donate");
  assert.equal(out.links[0]!.label, "Donate now");
  assert.equal(out.links[1]!.dynamicField, "FunraisinFundraisingUrl");
  assert.ok(
    out.html.includes(
      `https://mitonews.example.org/api/t/jc/deliv_1/${out.links[0]!.id}/tkey_1`,
    ),
  );
  assert.ok(
    out.html.includes(
      "https://mitonews.example.org/manage-email-preferences?token=abc",
    ),
  );
  assert.ok(
    out.html.includes(
      "https://mitonews.example.org/api/t/jo/deliv_1/tkey_1.gif",
    ),
  );
});

test("channel support gates Twilio SMS cleanly for Phase 3", () => {
  assert.equal(isChannelSupported("email"), true);
  assert.equal(isChannelSupported("sms"), false);
});

test("template and campaign thumbnail routes allow SAMEORIGIN iframe framing", async () => {
  const { default: nextConfig } = (await import(
    new URL("../next.config.mjs", import.meta.url).href
  )) as {
    default: {
      headers: () => Promise<
        { source: string; headers: { key: string; value: string }[] }[]
      >;
    };
  };
  const rules = await nextConfig.headers();
  for (const source of [
    "/api/campaigns/:id/thumbnail",
    "/api/templates/:id/thumbnail",
  ]) {
    const match = rules.find((rule) => rule.source === source);
    assert.ok(match, `Missing header override for ${source}`);
    assert.ok(
      match.headers.some(
        (h) => h.key === "X-Frame-Options" && h.value === "SAMEORIGIN",
      ),
      `${source} must set X-Frame-Options: SAMEORIGIN`,
    );
  }
});
