import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Shell } from "../components/shell";

function navigationAt(pathname: string) {
  return renderToStaticMarkup(
    React.createElement(
      PathnameContext.Provider,
      { value: pathname },
      React.createElement(Shell, { email: "test@example.com", children: null }),
    ),
  );
}

test("sidebar keeps every destination and opens the active section", () => {
  const html = navigationAt("/preferences");
  for (const href of [
    "/audiences",
    "/campaigns",
    "/events",
    "/lists",
    "/activity",
    "/templates",
    "/footers",
    "/archive",
    "/preferences",
    "/suppressions",
    "/resubscriptions",
    "/connections",
    "/settings",
  ]) {
    assert.ok(html.includes(`href="${href}"`), `${href} is missing`);
  }
  assert.equal((html.match(/<details[^>]* open=""/g) ?? []).length, 1);
  assert.match(
    html,
    /<a class="active" aria-current="page" href="\/preferences">/,
  );
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);

  const campaign = navigationAt("/campaigns/example/design");
  assert.match(campaign, /aria-current="page" href="\/campaigns"/);
  assert.doesNotMatch(campaign, /<details[^>]* open=""/);
});
