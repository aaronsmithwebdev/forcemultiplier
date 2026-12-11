import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authConfirmUrl,
  configuredSsoProviders,
  safeAuthNext,
  validatePassword,
  validateUserMutation,
} from "../lib/auth";
import { sendAuthEmail } from "../lib/users";

test("safeAuthNext blocks open redirects and preserves safe local paths", () => {
  assert.equal(safeAuthNext("/audiences"), "/audiences");
  assert.equal(
    safeAuthNext("/reset-password?mode=invite"),
    "/reset-password?mode=invite",
  );
  assert.equal(safeAuthNext("https://evil.example/phish"), "/audiences");
  assert.equal(safeAuthNext("//evil.example/phish"), "/audiences");
  assert.equal(safeAuthNext("/\\evil.example"), "/audiences");
  assert.equal(safeAuthNext("/audiences\r\nSet-Cookie: a=1"), "/audiences");
  assert.equal(safeAuthNext(null, "/connections"), "/connections");
});

test("configuredSsoProviders defaults to Google and Microsoft and respects overrides", () => {
  assert.deepEqual(configuredSsoProviders(undefined), ["google", "azure"]);
  assert.deepEqual(configuredSsoProviders(""), []);
  assert.deepEqual(configuredSsoProviders("google"), ["google"]);
  assert.deepEqual(configuredSsoProviders(" azure, GOOGLE , invalid, azure "), [
    "azure",
    "google",
  ]);
});

test("validatePassword enforces length bounds", () => {
  assert.throws(() => validatePassword("short"), /at least 10 characters/);
  assert.throws(() => validatePassword("a".repeat(129)), /128 characters/);
  assert.doesNotThrow(() => validatePassword("correct-horse-battery"));
});

test("validateUserMutation prevents self-lockout and removing the last active admin", () => {
  const admin = { id: "u1", role: "admin", status: "active" };
  const otherAdmin = { id: "u2", role: "admin", status: "active" };
  const member = { id: "u3", role: "member", status: "active" };

  assert.throws(
    () =>
      validateUserMutation({
        actorWorkspaceUserId: "u1",
        target: admin,
        activeAdminCount: 2,
        deleting: true,
      }),
    /cannot delete your own account/,
  );

  assert.throws(
    () =>
      validateUserMutation({
        actorWorkspaceUserId: "u1",
        target: admin,
        activeAdminCount: 2,
        nextStatus: "disabled",
      }),
    /cannot disable your own account/,
  );

  assert.throws(
    () =>
      validateUserMutation({
        actorWorkspaceUserId: "u1",
        target: admin,
        activeAdminCount: 1,
        nextRole: "member",
      }),
    /at least one active admin/,
  );

  assert.throws(
    () =>
      validateUserMutation({
        actorWorkspaceUserId: "u1",
        target: otherAdmin,
        activeAdminCount: 1,
        nextStatus: "disabled",
      }),
    /at least one active admin/,
  );

  assert.doesNotThrow(() =>
    validateUserMutation({
      actorWorkspaceUserId: "u1",
      target: otherAdmin,
      activeAdminCount: 2,
      nextRole: "member",
    }),
  );

  assert.doesNotThrow(() =>
    validateUserMutation({
      actorWorkspaceUserId: "u1",
      target: member,
      activeAdminCount: 1,
      deleting: true,
    }),
  );
});

test("authConfirmUrl constructs a local /auth/confirm URL", () => {
  const url = new URL(
    authConfirmUrl("tok_123", "invite", "/reset-password?mode=invite"),
  );
  assert.equal(url.pathname, "/auth/confirm");
  assert.equal(url.searchParams.get("token_hash"), "tok_123");
  assert.equal(url.searchParams.get("type"), "invite");
  assert.equal(url.searchParams.get("next"), "/reset-password?mode=invite");
});

test("sendAuthEmail escapes HTML and falls back gracefully without Mailgun key", async () => {
  const missing = await sendAuthEmail(
    {
      to: "user@example.com",
      subject: "Invite",
      heading: "Welcome",
      body: "Body",
      actionLabel: "Accept",
      actionUrl: "http://localhost:3000/auth/confirm?token_hash=1",
    },
    "",
  );
  assert.equal(missing.sent, false);

  const prevFrom = process.env.AUTH_FROM_EMAIL;
  process.env.AUTH_FROM_EMAIL = "MitoNews <noreply@example.com>";
  let sentForm: FormData | null = null;
  try {
    const delivered = await sendAuthEmail(
      {
        to: "user@example.com",
        subject: "Invite",
        heading: "Welcome <script>alert(1)</script>",
        body: "Click below & set password",
        actionLabel: "Accept invite",
        actionUrl:
          "http://localhost:3000/auth/confirm?token_hash=abc&type=invite",
      },
      "mg_test_key",
      (async (url, init) => {
        if (String(url).includes("/domains")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              items: [
                {
                  name: "service.example.com",
                  state: "active",
                  is_disabled: false,
                },
              ],
            }),
            { status: 200 },
          );
        }
        sentForm = init?.body as FormData;
        return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(delivered.sent, true);
    const html = String(sentForm!.get("html"));
    assert.equal(sentForm!.get("from"), "MitoNews <noreply@example.com>");
    assert.ok(html.includes(">MitoNews</p>"));
    assert.ok(!html.includes("ForceMultiplier"));
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

    delete process.env.AUTH_FROM_EMAIL;
    let fallbackForm: FormData | null = null;
    const fallbackDelivered = await sendAuthEmail(
      {
        to: "user@example.com",
        subject: "Invite",
        heading: "Welcome",
        body: "Body",
        actionLabel: "Accept invite",
        actionUrl:
          "http://localhost:3000/auth/confirm?token_hash=abc&type=invite",
      },
      "mg_test_key",
      (async (url, init) => {
        if (String(url).includes("/domains")) {
          return new Response(
            JSON.stringify({
              total_count: 2,
              items: [
                {
                  name: "news.mito.org.au",
                  state: "active",
                  is_disabled: false,
                },
                {
                  name: "service.mito.org.au",
                  state: "active",
                  is_disabled: false,
                },
              ],
            }),
            { status: 200 },
          );
        }
        assert.match(String(url), /\/v3\/service\.mito\.org\.au\/messages$/);
        fallbackForm = init?.body as FormData;
        return new Response(JSON.stringify({ id: "email_2" }), { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(fallbackDelivered.sent, true);
    assert.equal(fallbackForm!.get("from"), "MitoNews <noreply@mito.org.au>");
  } finally {
    if (prevFrom === undefined) delete process.env.AUTH_FROM_EMAIL;
    else process.env.AUTH_FROM_EMAIL = prevFrom;
  }
});
