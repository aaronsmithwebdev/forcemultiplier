import assert from "node:assert/strict";
import test from "node:test";
import { scheduledLocalTime } from "../lib/time-zone";

const now = new Date("2026-01-01T00:00:00Z");

test("campaign send time uses the workspace zone and rejects invalid DST times", () => {
  assert.equal(
    scheduledLocalTime(
      "2026-12-05T09:00",
      "Australia/Sydney",
      now,
    ).toISOString(),
    "2026-12-04T22:00:00.000Z",
  );
  assert.throws(
    () => scheduledLocalTime("2026-10-04T02:30", "Australia/Sydney", now),
    /daylight saving/,
  );
  assert.throws(
    () => scheduledLocalTime("2026-04-05T02:30", "Australia/Sydney", now),
    /daylight saving/,
  );
  assert.throws(
    () => scheduledLocalTime("2026-02-30T09:00", "Australia/Sydney", now),
    /valid/,
  );
  assert.throws(
    () =>
      scheduledLocalTime(
        "2026-01-01T09:00",
        "Australia/Sydney",
        new Date("2026-01-01T00:00:00Z"),
      ),
    /future/,
  );
});
