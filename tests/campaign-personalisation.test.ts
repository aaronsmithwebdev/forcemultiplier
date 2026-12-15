import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createParagraphBlock, type TemplateContent } from "@templatical/types";
import { db } from "../lib/db";
import {
  previewCampaignRecipients,
  prepareServiceNoticeHtml,
  saveAndPreviewCampaignAudience,
  startCampaignSend,
} from "../lib/campaign-sends";
import { sendMailgunTestHtml } from "../lib/campaign-email";

const content: TemplateContent = {
  blocks: [
    createParagraphBlock({
      content:
        '<p>Hello {{contact.FirstName}} — {{contact.FunraisinEventName}} <a href="{{contact.FunraisinFundraisingUrl}}">Your page</a></p><a href="{{unsubscribe_url}}">Unsubscribe</a>',
    }),
  ],
  settings: {
    width: 600,
    backgroundColor: "#ffffff",
    textColor: "#000000",
    linkUnderline: true,
    fontFamily: "Arial",
    locale: "en",
  },
};
const footer = {
  ...content,
  blocks: [createParagraphBlock({ content: "<p>Required footer</p>" })],
};
const selection = {
  audienceIds: ["autumn", "spring"],
  exclusionAudienceIds: ["excluded"],
  manualExclusions: ["manual@example.org"],
  exclusionRules: { conjunction: "AND" as const, items: [] },
};
function mock(t: TestContext, target: any, key: string, fn: any) {
  const original = target[key];
  target[key] = fn;
  t.after(() => {
    target[key] = original;
  });
}
function setup(t: TestContext, inherited: string[] = [], unpulled?: string) {
  const campaign = { serviceNotice: false, footer: { content: footer } };
  const rows = [
    {
      email: "sam@example.org",
      name: "Sam <Smith>",
      data: {
        FunraisinEventName: "Autumn Walk",
        FunraisinFundraisingUrl: "https://example.org/fundraisers/sam/autumn",
      },
      sourceRows: 1n,
      optedOut: false,
      suppressed: false,
      audienceExcluded: false,
      fieldExcluded: false,
      manuallyExcluded: false,
      deliveryBlocked: false,
    },
    {
      email: "pat@example.org",
      name: "Pat Jones",
      data: { FunraisinEventName: "Spring Walk" },
      sourceRows: 1n,
      optedOut: false,
      suppressed: false,
      audienceExcluded: false,
      fieldExcluded: false,
      manuallyExcluded: false,
      deliveryBlocked: false,
    },
  ];
  const queries: any[] = [];
  mock(t, db.campaign, "findUnique", async () => campaign);
  mock(t, db.audience, "findMany", async ({ where }: any) =>
    where.id.in.map((id: string) => ({
      id,
      exclusionAudienceIds: id === "autumn" ? inherited : [],
      runs: id === unpulled ? [] : [{ id: `run-${id}` }],
    })),
  );
  mock(t, db.pullRun, "findMany", async () => [
    { fields: ["FunraisinEventName", "FunraisinFundraisingUrl"] },
  ]);
  mock(t, db, "$queryRaw", async (query: any) => {
    queries.push(query);
    return rows;
  });
  mock(t, globalThis, "fetch", async () => {
    throw new Error("Preview must not call providers");
  });
  return { campaign, rows, queries };
}

test("preview candidates use the production audience precedence and all exclusions", async (t) => {
  const { queries } = setup(t);
  const result = await previewCampaignRecipients("campaign-1", selection, {
    search: "sam_100%",
  });
  assert.deepEqual(result, [
    { email: "sam@example.org", name: "Sam <Smith>" },
    { email: "pat@example.org", name: "Pat Jones" },
  ]);
  const query = queries[0];
  for (const value of [
    "run-autumn",
    "run-spring",
    "run-excluded",
    "manual@example.org",
    "%sam\\_100\\%%",
  ])
    assert.ok(query.values.includes(value));
  assert.match(query.sql, /array_position/);
  assert.match(query.sql, /GROUP BY m\."normalizedEmail"/);
  assert.match(query.sql, /x\."normalizedEmail" = i\.email/);
  assert.match(query.sql, /WHERE s\.email = i\.email AND s\.kind IN/);
  assert.match(
    query.sql,
    /JOIN "forcemultiplier"\."Suppression" s ON s\.email = pe\.email/,
  );
  assert.doesNotMatch(query.sql, /FROM candidates c\b/);
  assert.match(query.sql, /BOOL_OR\(m\."aliasSuppressed"\)/);
  assert.match(query.sql, /BOOL_AND\(m\."fieldExcluded"\)/);
  assert.match(query.sql, /ARRAY_AGG\(m\.name ORDER BY m\."fieldExcluded"/);
  assert.match(query.sql, /ARRAY_AGG\(m\.data ORDER BY m\."fieldExcluded"/);
  assert.match(
    query.sql,
    /ARRAY_AGG\(m\."salesforceId" ORDER BY m\."fieldExcluded"/,
  );
  assert.match(query.sql, /NOT "audienceExcluded" AND NOT "fieldExcluded"/);
  assert.match(query.sql, /NOT "manuallyExcluded" AND NOT "deliveryBlocked"/);
  assert.match(query.sql, /NOT "optedOut" AND NOT suppressed/);
  assert.match(query.sql, /LIMIT 25/);
});

test("included audiences add their saved exclusions to campaign previews", async (t) => {
  const { queries } = setup(t, ["inherited", "spring", "excluded"]);
  await previewCampaignRecipients("campaign-1", selection);
  const query = queries[0];
  assert.match(query.sql, /AND x\."runId" IN \(\?,\?,\?\)/);
  assert.ok(query.values.includes("run-inherited"));
  assert.equal(
    query.values.filter((value: string) => value === "run-excluded").length,
    1,
  );
});

test("category inclusion defaults unset preferences in and preference exclusions share the recipient query", async (t) => {
  const { queries } = setup(t);
  mock(t, db.preferenceCategory, "count", async () => 2);
  await previewCampaignRecipients("campaign-1", {
    ...selection,
    preferenceCategoryId: "category-a",
    preferenceExclusionIds: ["category-b"],
  });
  assert.match(
    queries[0].sql,
    /EXISTS \(\s*SELECT 1 FROM "forcemultiplier"\."CategoryPreference" cp\s*WHERE cp\.email=i\.email AND cp\."categoryId"=\? AND NOT cp\."optedIn"\s*\) AS "categoryMissing"/,
  );
  assert.doesNotMatch(
    queries[0].sql,
    /NOT EXISTS \(\s*SELECT 1 FROM "forcemultiplier"\."CategoryPreference" cp\s*WHERE cp\.email=i\.email AND cp\."categoryId"=\? AND cp\."optedIn"/,
  );
  assert.match(
    queries[0].sql,
    /EXISTS \(\s*SELECT 1 FROM "forcemultiplier"\."CategoryPreference" cp\s*WHERE cp\.email=i\.email AND cp\."categoryId" IN \(\?\) AND cp\."optedIn"\s*\) AS "preferenceExcluded"/,
  );
  assert.ok(queries[0].values.includes("category-a"));
  assert.ok(queries[0].values.includes("category-b"));
});

test("recipient counts include inherited exclusions without saving them as manual choices", async (t) => {
  const { queries, rows } = setup(t, ["inherited"]);
  rows[1].audienceExcluded = true;
  let saved: any;
  mock(t, db.campaign, "update", async ({ data }: any) => {
    saved = data;
    return { serviceNotice: false };
  });
  const counts = await saveAndPreviewCampaignAudience("campaign-1", selection);
  assert.equal(counts.recipients, 1);
  assert.equal(counts.excluded, 1);
  assert.ok(queries[0].values.includes("run-inherited"));
  assert.deepEqual(saved.exclusionAudienceIds, ["excluded"]);
});

test("removing every included audience saves the empty selection", async (t) => {
  const { queries } = setup(t);
  let saved: any;
  mock(t, db.campaign, "update", async ({ data }: any) => {
    saved = data;
    return { serviceNotice: false };
  });
  const counts = await saveAndPreviewCampaignAudience("campaign-1", {
    ...selection,
    audienceIds: [],
  });
  assert.deepEqual(saved.audienceIds, []);
  assert.equal(counts.recipients, 0);
  assert.equal(queries.length, 0);
});

test("an inherited exclusion without a completed pull blocks campaign preview", async (t) => {
  setup(t, ["unpulled"], "unpulled");
  await assert.rejects(
    previewCampaignRecipients("campaign-1", selection),
    /Every excluded audience needs a completed Salesforce snapshot/,
  );
});

test("a send freezes inherited email exclusions with the selected exclusions", async (t) => {
  const originalKey = process.env.MAILGUN_API_KEY;
  process.env.MAILGUN_API_KEY = "test-key";
  t.after(() => {
    if (originalKey === undefined) delete process.env.MAILGUN_API_KEY;
    else process.env.MAILGUN_API_KEY = originalKey;
  });
  mock(t, db.campaign, "findUnique", async () => ({
    id: "campaign-1",
    send: null,
    sourceArchiveId: "archive-1",
    audienceIds: ["autumn", "spring"],
    exclusionAudienceIds: ["selected", "inherited"],
    subject: "Test",
    fromName: "Sender",
    fromEmail: "sender@example.org",
    replyToEmail: "sender@example.org",
    content,
    footer: null,
    serviceNotice: true,
    preferenceCategoryId: null,
    preferenceExclusionIds: [],
    manualExclusions: [],
    exclusionRules: { conjunction: "AND", items: [] },
  }));
  mock(t, db.audience, "findMany", async ({ where }: any) =>
    where.id.in.map((id: string) => ({
      id,
      exclusionAudienceIds: id === "autumn" ? ["inherited", "spring"] : [],
      runs: [{ id: `run-${id}` }],
    })),
  );
  mock(t, globalThis, "fetch", async () =>
    Response.json({
      total_count: 1,
      items: [
        {
          name: "service.example.org",
          state: "active",
          is_disabled: false,
        },
      ],
    }),
  );
  let saved: any;
  mock(t, db.campaignSend, "create", async ({ data }: any) => {
    saved = data;
    return data;
  });
  await startCampaignSend("campaign-1", "user-1");
  assert.equal(saved.status, "refreshing");
  assert.deepEqual(saved.excludeAudienceIds, [
    "selected",
    "inherited",
    "spring",
  ]);
  assert.deepEqual(saved.excludeRunIds, [
    "run-selected",
    "run-inherited",
    "run-spring",
  ]);
});

test("marketing sends require an explicit category choice", async (t) => {
  mock(t, db.campaign, "findUnique", async () => ({
    id: "campaign-1",
    send: null,
    audienceIds: ["audience-1"],
    preferenceCategoryId: null,
    serviceNotice: false,
  }));
  await assert.rejects(
    startCampaignSend("campaign-1", "staff-1"),
    /Choose an email category or No category/,
  );
});

test("two recipient previews resolve names, event URLs and missing values without changing the design", async (t) => {
  setup(t);
  const original = JSON.stringify(content);
  const result = await previewCampaignRecipients("campaign-1", selection, {
    emails: ["sam@example.org", "pat@example.org"],
    content,
  });
  assert.equal(result.length, 2);
  assert.match(result[0]!.html!, /Hello Sam/);
  assert.match(result[0]!.html!, /Autumn Walk/);
  assert.match(
    result[0]!.html!,
    /href="https:\/\/example.org\/fundraisers\/sam\/autumn"/,
  );
  assert.match(result[0]!.html!, /#test-unsubscribe/);
  assert.match(result[0]!.html!, /Required footer/);
  assert.doesNotMatch(result[0]!.html!, /\{\{contact\./);
  assert.deepEqual(result[0]!.missingFields, []);
  assert.match(result[1]!.html!, /Hello Pat/);
  assert.match(result[1]!.html!, /Spring Walk/);
  assert.deepEqual(result[1]!.missingFields, ["FunraisinFundraisingUrl"]);
  assert.equal(JSON.stringify(content), original);
});

test("recipient preview applies custom merge tag fallbacks and omits covered missing fields", async (t) => {
  const { rows } = setup(t);
  rows[1]!.name = "";
  const fallbackContent: TemplateContent = {
    ...content,
    blocks: [
      createParagraphBlock({
        content:
          '<p>Hello {{contact.FirstName|friend}} — {{contact.FunraisinFundraisingUrl|https://mito.org.au}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>',
      }),
    ],
  };
  const [sample] = await previewCampaignRecipients("campaign-1", selection, {
    emails: ["pat@example.org"],
    content: fallbackContent,
  });
  assert.match(sample!.html!, /Hello friend/);
  assert.match(sample!.html!, /https:\/\/mito\.org\.au/);
  assert.deepEqual(sample!.missingFields, []);
});

test("marketing previews reject opted-out, excluded and unrelated samples", async (t) => {
  const { rows } = setup(t);
  for (const flag of [
    "optedOut",
    "suppressed",
    "audienceExcluded",
    "fieldExcluded",
    "manuallyExcluded",
    "deliveryBlocked",
  ] as const) {
    rows[0]![flag] = true;
    await assert.rejects(
      previewCampaignRecipients("campaign-1", selection, {
        emails: ["sam@example.org"],
        content,
      }),
      /no longer eligible/,
    );
    rows[0]![flag] = false;
  }
  await assert.rejects(
    previewCampaignRecipients("campaign-1", selection, {
      emails: ["outside@example.org"],
      content,
    }),
    /no longer eligible/,
  );
  await assert.rejects(
    previewCampaignRecipients("campaign-1", selection, {
      emails: ["a@example.org", "b@example.org", "c@example.org"],
      content,
    }),
    /at most two/,
  );
  await assert.rejects(
    previewCampaignRecipients("campaign-1", selection, { content }),
    /Choose a preview recipient/,
  );
  await assert.rejects(
    previewCampaignRecipients("campaign-1", { ...selection, audienceIds: [] }),
    /Choose a send audience/,
  );
});

test("service notice previews use the same personalisation and opt-out policy as delivery", async (t) => {
  const { campaign, rows } = setup(t);
  campaign.serviceNotice = true;
  rows[0]!.optedOut = true;
  const design = {
    ...content,
    blocks: [
      createParagraphBlock({
        content:
          "<p>Hello {{contact.FirstName}} {{contact.FunraisinEventName}}</p>",
      }),
    ],
  };
  const result = await previewCampaignRecipients("campaign-1", selection, {
    emails: ["sam@example.org"],
    content: design,
  });
  assert.match(result[0]!.html!, /Hello Sam Autumn Walk/);
  assert.equal(
    prepareServiceNoticeHtml(
      "Hello {{contact.FirstName}} {{contact.FunraisinEventName}}",
      rows[0]!,
    ),
    "Hello Sam Autumn Walk",
  );
  await assert.rejects(
    previewCampaignRecipients("campaign-1", selection, {
      emails: ["sam@example.org"],
      content,
    }),
    /cannot contain an unsubscribe link/,
  );
});

test("personalised test copies use the tester destination with the sampled person's content", async (t) => {
  setup(t);
  const [sample] = await previewCampaignRecipients("campaign-1", selection, {
    emails: ["sam@example.org"],
    content,
  });
  const request = (async (url: unknown, options: RequestInit) => {
    if (String(url).includes("/domains")) {
      return Response.json({
        total_count: 1,
        items: [
          { name: "service.example.org", state: "active", is_disabled: false },
        ],
      });
    }
    const form = options.body as FormData;
    assert.equal(form.get("to"), "author@example.org");
    assert.match(String(form.get("html")), /Hello Sam/);
    assert.match(String(form.get("html")), /fundraisers\/sam\/autumn/);
    assert.equal(form.get("subject"), "[TEST] Autumn Walk");
    return Response.json({ id: "test-1" });
  }) as typeof fetch;
  await sendMailgunTestHtml(
    {
      subject: "Autumn Walk",
      fromName: "Team",
      fromEmail: "team@example.org",
      replyToEmail: "team@example.org",
      footerContent: footer,
    },
    "author@example.org",
    sample!.html!,
    "test-key",
    request,
  );
});
