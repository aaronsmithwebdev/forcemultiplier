import test from "node:test";
import assert from "node:assert/strict";
import {
  editable,
  hasRequiredHeaders,
  sameAddress,
  updatedAddress,
} from "../scripts/update-cc-compliance-address";

test("bulk address update changes only the exact incorrect street line", () => {
  const current = {
    organization_name: "Mito Foundation",
    address_line1: "3/727 George St",
    address_line2: "Old suite",
    city: "Haymarket",
    state_name: "NSW",
    postal_code: "2000",
    country_code: "au",
    country_name: "Australia",
  };
  const next = updatedAddress(current);
  assert.deepEqual(next, {
    ...current,
    address_line1: "Level 3, 727 George St",
  });
  assert.equal(sameAddress(current, next), false);
  assert.equal(sameAddress(next, next), true);
  assert.throws(() => updatedAddress(next));
  assert.throws(() => updatedAddress({ ...current, address_line1: "Old St" }));
});

test("only draft or supported sent primary activities are changed", () => {
  assert.equal(
    editable({
      role: "primary_email",
      current_status: "DRAFT",
      format_type: 2,
    }),
    true,
  );
  assert.equal(
    editable({ role: "primary_email", current_status: "DONE", format_type: 4 }),
    true,
  );
  assert.equal(
    editable({ role: "primary_email", current_status: "DONE", format_type: 2 }),
    false,
  );
  assert.equal(
    editable({ role: "resend", current_status: "DONE", format_type: 4 }),
    false,
  );
  assert.equal(
    editable({
      role: "primary_email",
      current_status: "SCHEDULED",
      format_type: 4,
    }),
    false,
  );
  assert.equal(
    hasRequiredHeaders({
      from_name: "Mito",
      from_email: "a@example.com",
      reply_to_email: "a@example.com",
      subject: "News",
    }),
    true,
  );
  assert.equal(
    hasRequiredHeaders({
      from_name: "Mito",
      reply_to_email: "a@example.com",
      subject: "News",
    }),
    false,
  );
});
