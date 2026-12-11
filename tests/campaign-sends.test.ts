import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMailgunRecipientVariables,
  campaignExclusionSql,
  extractFunraisinMergeFields,
  newlySuppressedCount,
  prepareBroadcastHtml,
  prepareMailgunHtml,
  prepareServiceNoticeHtml,
  recipientIsEligible,
  uniqueEmails,
} from "../lib/campaign-sends";
import { db } from "../lib/db";

test("broadcast HTML translates Templatical delivery tags for Mailgun recipient variables", () => {
  const prepared = prepareMailgunHtml(
    '<html><body>Hello {{contact.FirstName}} {{contact.LastName}} ({{contact.Email}}). <a href="{{unsubscribe_url}}">Leave</a></body></html>',
    { serviceNotice: false },
  );
  assert.match(prepared.html, /%recipient\.first_name%/);
  assert.match(prepared.html, /%recipient\.last_name%/);
  assert.match(prepared.html, /%recipient\.email%/);
  assert.match(prepared.html, /href="%recipient\.preference_url%">Leave/);
  assert.equal(prepared.slots[0]?.fallback, "there");
});

test("service notices personalize safely without an unsubscribe link", () => {
  assert.equal(
    prepareServiceNoticeHtml(
      "<p>Hello {{contact.FirstName}} {{contact.LastName}} ({{contact.Email}})</p>",
      { email: "sam@example.org", name: "Sam <Smith>" },
    ),
    "<p>Hello Sam &lt;Smith&gt; (sam@example.org)</p>",
  );
  assert.throws(
    () =>
      prepareServiceNoticeHtml('<a href="{{unsubscribe_url}}">Leave</a>', {
        email: "sam@example.org",
        name: "Sam Smith",
      }),
    /cannot contain an unsubscribe link/,
  );
});

test("service notices include marketing opt-outs but retain explicit exclusions", () => {
  const optedOut = {
    optedOut: true,
    suppressed: true,
    audienceExcluded: false,
    fieldExcluded: false,
    manuallyExcluded: false,
    deliveryBlocked: false,
    categoryMissing: false,
    preferenceExcluded: false,
  };
  assert.equal(recipientIsEligible(optedOut, false), false);
  assert.equal(recipientIsEligible(optedOut, true), true);
  assert.equal(
    recipientIsEligible({ ...optedOut, manuallyExcluded: true }, true),
    false,
  );
  assert.equal(
    recipientIsEligible({ ...optedOut, deliveryBlocked: true }, true),
    false,
  );
  assert.equal(
    recipientIsEligible({ ...optedOut, categoryMissing: true }, true),
    true,
  );
  assert.equal(
    recipientIsEligible({ ...optedOut, preferenceExcluded: true }, true),
    true,
  );
  assert.equal(
    recipientIsEligible(
      {
        ...optedOut,
        optedOut: false,
        suppressed: false,
        categoryMissing: true,
      },
      false,
    ),
    false,
  );
  assert.equal(
    recipientIsEligible(
      {
        ...optedOut,
        optedOut: false,
        suppressed: false,
        preferenceExcluded: true,
      },
      false,
    ),
    false,
  );
});

test("broadcast HTML adds a preference footer and rejects unsupported fields", () => {
  assert.match(
    prepareBroadcastHtml("<html><body>Hello</body></html>"),
    /Manage email preferences or unsubscribe.*<\/body>/,
  );
  assert.throws(
    () => prepareBroadcastHtml("Hello {{contact.Account.Name}}"),
    /Account\.Name/,
  );
});

test("manual exclusions are normalized and deduplicated", () => {
  assert.deepEqual(uniqueEmails([" A@Example.org ", "a@example.org", ""]), [
    "a@example.org",
  ]);
});

test("Mailgun recipient variables carry tracking keys and preference links for marketing sends", () => {
  const original = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  try {
    const prepared = prepareMailgunHtml(
      "<p>Hello {{contact.FirstName}} {{contact.LastName}}</p>",
      { serviceNotice: false },
    );
    const marketingVars = buildMailgunRecipientVariables(
      { email: "sam@example.org", name: "Sam Smith", trackingKey: "trk_1" },
      prepared.slots,
      "send_1",
      false,
    );
    assert.equal(marketingVars.first_name, "Sam");
    assert.equal(marketingVars.last_name, "Smith");
    assert.equal(marketingVars.tracking_id, "trk_1");
    assert.match(marketingVars.preference_url, /manage-email-preferences/);
    assert.match(
      marketingVars.one_click_unsubscribe_url,
      /\/api\/email-preferences\/one-click\?/,
    );
    const serviceVars = buildMailgunRecipientVariables(
      { email: "sam@example.org", name: "Sam Smith", trackingKey: "trk_1" },
      prepared.slots,
      "send_1",
      true,
    );
    assert.equal(serviceVars.preference_url, undefined);
    assert.equal(serviceVars.one_click_unsubscribe_url, undefined);
  } finally {
    if (original === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = original;
  }
});

test("campaigns recheck durable suppressions and explicit category opt-outs before broadcast", async (t) => {
  const original = db.$queryRaw;
  let capturedSql = "";
  db.$queryRaw = (async (query: { sql: string }) => {
    capturedSql = query.sql;
    return [{ count: 2n }];
  }) as typeof original;
  t.after(() => {
    db.$queryRaw = original;
  });
  assert.equal(await newlySuppressedCount("send-1"), 2);
  assert.match(
    capturedSql,
    /send\."preferenceCategoryId" IS NOT NULL AND send\."preferenceCategoryId" <> '' AND EXISTS \(\s*SELECT 1 FROM "forcemultiplier"\."CategoryPreference" cp\s*WHERE cp\.email=r\.email AND cp\."categoryId"=send\."preferenceCategoryId" AND NOT cp\."optedIn"\s*\)/,
  );
});

test("campaign field exclusions preserve nested AND and OR logic", () => {
  const query = campaignExclusionSql({
    conjunction: "AND",
    items: [
      {
        field: "Status__c",
        type: "string",
        operator: "eq",
        value: "Inactive",
        conjunction: "AND",
      },
      {
        conjunction: "OR",
        items: [
          {
            field: "Lifetime_Value__c",
            type: "currency",
            operator: "lt",
            value: "50",
            conjunction: "AND",
          },
          {
            field: "Email",
            type: "email",
            operator: "contains",
            value: "@example.org",
            conjunction: "AND",
          },
        ],
      },
    ],
  });
  assert.match(query.sql, / AND /);
  assert.match(query.sql, / OR /);
  assert.deepEqual(query.values, [
    "Status__c",
    "Inactive",
    "Lifetime_Value__c",
    "Lifetime_Value__c",
    50,
    "Email",
    "%@example.org%",
  ]);
});

test("Funraisin merge fields reach Mailgun batches and service notices", () => {
  const original = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  try {
    const tag = "{{ contact.FunraisinLastDonatedToName }}";
    const prepared = prepareMailgunHtml(`<p>${tag}</p>`, {
      serviceNotice: false,
    });
    assert.match(prepared.html, /%recipient\.FunraisinLastDonatedToName%/);
    assert.equal(
      prepareServiceNoticeHtml(`<p>${tag}</p>`, {
        email: "sam@example.org",
        name: "Sam",
        data: { FunraisinLastDonatedToName: "Alex <Jones> $&" },
      }),
      "<p>Alex &lt;Jones&gt; $&amp;</p>",
    );
    assert.equal(
      prepareServiceNoticeHtml(`<p>${tag}</p>`, {
        email: "sam@example.org",
        name: "Sam",
      }),
      "<p></p>",
    );
    const preparedMulti = prepareMailgunHtml(
      "<p>{{contact.FunraisinEventName}} · {{contact.FunraisinDonationCount}}</p>",
      { serviceNotice: false },
    );
    const vars = buildMailgunRecipientVariables(
      {
        email: "sam@example.org",
        name: "Sam Smith",
        data: {
          FunraisinEventName: 'Walk, "Together"',
          FunraisinDonationCount: 3,
        },
      },
      preparedMulti.slots,
      "send_1",
      false,
    );
    assert.equal(vars.FunraisinEventName, "Walk, &quot;Together&quot;");
    assert.equal(vars.FunraisinDonationCount, "3");
  } finally {
    if (original === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = original;
  }
});

test("custom merge tag fallbacks work across Mailgun recipient variables and service notices", () => {
  const original = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  try {
    const prepared = prepareMailgunHtml(
      '<html><body>Hello {{contact.FirstName|friend}}, {{contact.FirstName | default: "Mito supporter"}}, {{contact.FirstName|}}, {{contact.FirstName|O\'Brien & Co}}, {{contact.LastName|Member}}, {{contact.FunraisinEventName|our walk}}</body></html>',
      { serviceNotice: false },
    );
    const vars = buildMailgunRecipientVariables(
      { email: "blank@example.org", name: null, data: {} },
      prepared.slots,
      "send_1",
      false,
    );
    const resolved = prepared.html.replace(
      /%recipient\.([A-Za-z0-9_]+)%/g,
      (_, key: string) => vars[key] ?? "",
    );
    assert.match(
      resolved,
      /Hello friend, Mito supporter, , O&#39;Brien &amp; Co, Member, our walk/,
    );

    assert.throws(
      () => prepareBroadcastHtml("<p>Hello {{contact.FirstName|a|b}}</p>"),
      /cannot contain/,
    );
    assert.throws(
      () =>
        prepareBroadcastHtml(
          "<p>[[IF firstName IS NOTEMPTY]]Hello [[firstName]][[ELSE]]Hello[[ENDIF]],</p>",
        ),
      /unconverted Constant Contact merge tags/,
    );

    assert.equal(
      prepareServiceNoticeHtml(
        '<p>Hello {{contact.FirstName|friend}}, {{contact.FirstName | default: "supporter"}}, {{contact.FirstName|}}, {{contact.FirstName}}, {{contact.LastName|Member}}, {{contact.FunraisinEventName|Mito Walk}}, {{contact.FunraisinDonationCount|none}}</p>',
        {
          email: "blank@example.org",
          name: null,
          data: { FunraisinDonationCount: 0 },
        },
      ),
      "<p>Hello friend, supporter, , there, Member, Mito Walk, 0</p>",
    );
    assert.equal(
      prepareServiceNoticeHtml(
        "<p>Hello {{contact.FirstName|friend}}, {{contact.LastName|Member}}</p>",
        { email: "ada@example.org", name: "Ada Lovelace" },
      ),
      "<p>Hello Ada, Lovelace</p>",
    );
    assert.throws(
      () =>
        prepareServiceNoticeHtml("<p>Hello [[firstName]]</p>", {
          email: "ada@example.org",
          name: "Ada",
        }),
      /unconverted Constant Contact merge tags/,
    );

    const extracted = extractFunraisinMergeFields({
      blocks: [
        {
          type: "paragraph",
          content: "<p>Welcome to {{contact.FunraisinEventName|our walk}}</p>",
        },
      ],
    });
    assert.deepEqual(extracted.fields, ["FunraisinEventName"]);
    assert.deepEqual(extracted.fallbacks, { FunraisinEventName: "our walk" });
  } finally {
    if (original === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = original;
  }
});
