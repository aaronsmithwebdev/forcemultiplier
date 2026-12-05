import assert from "node:assert/strict";
import test from "node:test";
import { campaignListStatus } from "../components/campaigns";

const draft = {
  id: "1",
  name: "Newsletter",
  status: "draft",
  subject: "Hello",
  updatedAt: "2026-12-05T00:00:00.000Z",
  send: null,
};

test("campaign list groups drafts, sent campaigns, and sends needing review", () => {
  assert.deepEqual(campaignListStatus(draft), {
    label: "Draft",
    group: "draft",
    tone: "",
  });
  const send = {
    status: "sent",
    createdAt: draft.updatedAt,
    scheduledAt: null,
    finishedAt: draft.updatedAt,
    _count: { recipients: 42 },
  };
  assert.equal(campaignListStatus({ ...draft, send }).group, "sent");
  assert.equal(
    campaignListStatus({ ...draft, send: { ...send, status: "review" } }).label,
    "Needs review",
  );
  assert.equal(
    campaignListStatus({ ...draft, send: { ...send, status: "pending" } })
      .group,
    "active",
  );
  assert.equal(
    campaignListStatus({ ...draft, send: { ...send, status: "scheduled" } })
      .label,
    "Scheduled",
  );
  assert.equal(
    campaignListStatus({ ...draft, send: { ...send, status: "waiting" } })
      .label,
    "Scheduled",
  );
  assert.equal(
    campaignListStatus({ ...draft, send: { ...send, status: "canceled" } })
      .group,
    "canceled",
  );
});
