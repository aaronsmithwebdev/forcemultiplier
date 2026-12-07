import assert from "node:assert/strict";
import test from "node:test";
import {
  campaignExclusionSql,
  extractFunraisinMergeFields,
  newlySuppressedCount,
  prepareBroadcastHtml,
  prepareServiceNoticeHtml,
  recipientIsEligible,
  resendContactImportCsv,
  uniqueEmails,
} from "../lib/campaign-sends";
import { db } from "../lib/db";

test("broadcast HTML translates Templatical delivery tags", () => {
  const html = prepareBroadcastHtml(
    '<html><body>Hello {{contact.FirstName}} {{contact.LastName}} ({{contact.Email}}). <a href="{{unsubscribe_url}}">Leave</a></body></html>',
  );
  assert.match(html, /\{\{\{contact\.first_name\|there\}\}\}/);
  assert.match(html, /\{\{\{contact\.last_name\}\}\}/);
  assert.match(html, /\{\{\{contact\.email\}\}\}/);
  assert.match(html, /\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}/);
  assert.equal(html.match(/RESEND_UNSUBSCRIBE_URL/g)?.length, 1);
  assert.match(html, /href="\{\{\{contact\.preference_url\}\}\}">Leave/);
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
    false,
  );
  assert.equal(
    recipientIsEligible({ ...optedOut, preferenceExcluded: true }, true),
    false,
  );
});

test("broadcast HTML adds an unsubscribe footer and rejects unsupported fields", () => {
  assert.match(
    prepareBroadcastHtml("<html><body>Hello</body></html>"),
    /Unsubscribe.*<\/body>/,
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

test("Resend contact imports retain the Salesforce Contact ID", () => {
  assert.equal(
    resendContactImportCsv([
      {
        email: "sam@example.org",
        name: "Sam Smith",
        salesforceId: "003000000000000001",
      },
    ]),
    'Email,First Name,Last Name,Salesforce Contact ID\n"sam@example.org","Sam","Smith","003000000000000001"',
  );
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

test("Funraisin merge fields reach broadcasts, service notices and recipient imports", () => {
  const tag = "{{ contact.FunraisinLastDonatedToName }}";
  assert.match(
    prepareBroadcastHtml(`<p>${tag}</p>`),
    /\{\{\{contact\.FunraisinLastDonatedToName\}\}\}/,
  );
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
  const csv = resendContactImportCsv(
    [
      {
        email: "sam@example.org",
        name: "Sam Smith",
        salesforceId: "003000000000000001",
        data: {
          FunraisinEventName: 'Walk, "Together"',
          FunraisinDonationCount: 3,
        },
      },
    ],
    ["FunraisinEventName", "FunraisinDonationCount"],
  );
  assert.match(
    csv,
    /Salesforce Contact ID,FunraisinEventName,FunraisinDonationCount/,
  );
  assert.match(csv, /"Walk, &quot;Together&quot;","3"$/);
});

test("custom merge tag fallbacks work across broadcasts, service notices, and Funraisin imports", () => {
  const broadcast = prepareBroadcastHtml(
    '<html><body>Hello {{contact.FirstName|friend}}, {{contact.FirstName | default: "Mito supporter"}}, {{contact.FirstName|}}, {{contact.FirstName|O\'Brien & Co}}, {{contact.LastName|Member}}, {{contact.FunraisinEventName|our walk}}</body></html>',
  );
  assert.match(broadcast, /Hello \{\{\{contact\.first_name\|friend\}\}\},/);
  assert.match(broadcast, /\{\{\{contact\.first_name\|Mito supporter\}\}\},/);
  assert.match(broadcast, /\{\{\{contact\.first_name\}\}\},/);
  assert.match(
    broadcast,
    /\{\{\{contact\.first_name\|O&#39;Brien &amp; Co\}\}\},/,
  );
  assert.match(broadcast, /\{\{\{contact\.last_name\|Member\}\}\},/);
  assert.match(broadcast, /\{\{\{contact\.FunraisinEventName\|our walk\}\}\}/);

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
  const csv = resendContactImportCsv(
    [
      {
        email: "sam@example.org",
        name: "Sam",
        salesforceId: "003000000000000001",
        data: {},
      },
    ],
    extracted.fields,
    false,
    false,
    extracted.fallbacks,
  );
  assert.match(csv, /"our walk"$/);
});
