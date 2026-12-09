import assert from "node:assert/strict";
import test from "node:test";
import {
  contactFieldValues,
  contactsPageHref,
  displayContactValue,
  mirrorContactName,
  mirrorContactsWhere,
  mirrorStatusSummary,
  parseContactsPage,
  parseMirrorContactStatus,
} from "../lib/contacts";

test("contact fields use the newest captured Salesforce value", () => {
  const audience = { id: "audience-1", name: "Supporters" };
  const fields = contactFieldValues([
    {
      data: { Level__c: "Gold", Account: { Name: "New account" } },
      run: {
        fields: ["Level__c", "Account.Name"],
        createdAt: new Date("2026-09-28T02:00:00Z"),
        finishedAt: new Date("2026-09-28T02:01:00Z"),
        audience,
      },
    },
    {
      data: { Level__c: "Silver", Legacy__c: true },
      run: {
        fields: ["Level__c", "Legacy__c"],
        createdAt: new Date("2026-09-27T02:00:00Z"),
        finishedAt: null,
        audience,
      },
    },
  ]);

  assert.deepEqual(
    fields.map(({ field, value }) => [field, value]),
    [
      ["Account.Name", "New account"],
      ["Legacy__c", true],
      ["Level__c", "Gold"],
    ],
  );
  assert.equal(displayContactValue(true), "Yes");
  assert.equal(displayContactValue(null), "—");
});

test("mirror contact filter scopes active org rows, status, and multi-term search", () => {
  assert.deepEqual(mirrorContactsWhere("00D1", "", "all"), {
    orgId: "00D1",
    deletedAt: null,
  });

  assert.deepEqual(
    mirrorContactsWhere("00D1", "  Jane   Smith  ", "not_opted_out"),
    {
      orgId: "00D1",
      deletedAt: null,
      optedOut: false,
      AND: [
        {
          OR: [
            { firstName: { contains: "Jane", mode: "insensitive" } },
            { lastName: { contains: "Jane", mode: "insensitive" } },
            { email: { contains: "Jane", mode: "insensitive" } },
            { salesforceId: { contains: "Jane", mode: "insensitive" } },
          ],
        },
        {
          OR: [
            { firstName: { contains: "Smith", mode: "insensitive" } },
            { lastName: { contains: "Smith", mode: "insensitive" } },
            { email: { contains: "Smith", mode: "insensitive" } },
            { salesforceId: { contains: "Smith", mode: "insensitive" } },
          ],
        },
      ],
    },
  );

  assert.deepEqual(mirrorContactsWhere("00D1", "", "opted_out"), {
    orgId: "00D1",
    deletedAt: null,
    optedOut: true,
  });

  assert.deepEqual(mirrorContactsWhere("00D1", "", "no_email"), {
    orgId: "00D1",
    deletedAt: null,
    email: null,
  });

  const manyTerms = mirrorContactsWhere("00D1", "a b c d e f g", "all");
  assert.equal(Array.isArray(manyTerms.AND) ? manyTerms.AND.length : 0, 5);
});

test("contacts page helpers normalize params, hrefs, names, and mirror status", () => {
  assert.equal(parseMirrorContactStatus("opted_out"), "opted_out");
  assert.equal(parseMirrorContactStatus("invalid"), "all");
  assert.equal(parseContactsPage("0"), 1);
  assert.equal(parseContactsPage("2"), 2);
  assert.equal(parseContactsPage("999999"), 3000);

  assert.equal(contactsPageHref({}), "/contacts");
  assert.equal(
    contactsPageHref({
      q: "  jane@example.com ",
      status: "opted_out",
      page: 2,
    }),
    "/contacts?q=jane%40example.com&status=opted_out&page=2",
  );

  assert.equal(
    mirrorContactName({ firstName: "Jane", lastName: "Smith" }),
    "Jane Smith",
  );
  assert.equal(
    mirrorContactName({ firstName: null, lastName: null }),
    "Unnamed contact",
  );

  assert.match(mirrorStatusSummary(null), /has not run yet/);
  assert.match(
    mirrorStatusSummary({
      enabled: false,
      phase: "incremental",
      processed: 0,
      total: 0,
      lastCompletedAt: null,
      error: null,
      orgId: "00D1",
    }),
    /paused/,
  );
  assert.match(
    mirrorStatusSummary({
      enabled: true,
      phase: "bootstrap",
      processed: 250,
      total: 1000,
      lastCompletedAt: null,
      error: null,
      orgId: "00D1",
    }),
    /250 of 1,000/,
  );
});
