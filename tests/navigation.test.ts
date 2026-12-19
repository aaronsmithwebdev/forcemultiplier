import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Shell } from "../components/shell";

function navigationAt(pathname: string, role: "admin" | "member" = "admin") {
  return renderToStaticMarkup(
    React.createElement(
      PathnameContext.Provider,
      { value: pathname },
      React.createElement(Shell, {
        email: "test@example.com",
        role,
        children: null,
      }),
    ),
  );
}

test("sidebar keeps every destination for admins and opens the active section", () => {
  const html = navigationAt("/preferences", "admin");
  for (const href of [
    "/audiences",
    "/campaigns",
    "/journeys",
    "/contacts",
    "/events",
    "/lists",
    "/activity",
    "/templates",
    "/footers",
    "/archive",
    "/preferences",
    "/suppressions",
    "/resubscriptions",
    "/users",
    "/connections",
    "/settings",
    "/account",
  ]) {
    assert.ok(html.includes(`href="${href}"`), `${href} is missing`);
  }
  assert.equal((html.match(/<details[^>]* open=""/g) ?? []).length, 1);
  assert.match(
    html,
    /<a class="active" aria-current="page" href="\/preferences">/,
  );
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);

  const contact = navigationAt("/contacts/0038d00000ABCDE", "member");
  assert.match(contact, /aria-current="page" href="\/contacts"/);
  assert.equal((contact.match(/<details[^>]* open=""/g) ?? []).length, 1);

  const campaign = navigationAt("/campaigns/example/design", "admin");
  assert.match(campaign, /aria-current="page" href="\/campaigns"/);
  assert.doesNotMatch(campaign, /<details[^>]* open=""/);
});

test("sidebar hides admin-only destinations from members", () => {
  const html = navigationAt("/audiences", "member");
  assert.ok(html.includes('href="/audiences"'));
  assert.ok(html.includes('href="/journeys"'));
  assert.ok(html.includes('href="/contacts"'));
  assert.ok(html.includes('href="/account"'));
  assert.ok(!html.includes('href="/users"'));
  assert.ok(!html.includes('href="/connections"'));
  assert.ok(!html.includes('href="/settings"'));
});
