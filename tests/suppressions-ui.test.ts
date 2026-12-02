import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Suppressions } from "../components/suppressions";
import { TimeZoneProvider } from "../components/time-zone";

test("suppression page waits for data before showing send status", () => {
  const html = renderToStaticMarkup(
    createElement(TimeZoneProvider, {
      initialTimeZone: "Australia/Sydney",
      children: createElement(Suppressions),
    }),
  );
  assert.match(html, /aria-label="Loading"/);
  assert.doesNotMatch(
    html,
    /Action needed|Checks passed|Salesforce two-way opt-out sync/,
  );
});
