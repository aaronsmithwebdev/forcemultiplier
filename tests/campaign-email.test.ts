import assert from "node:assert/strict";
import test from "node:test";
import {
  createParagraphBlock,
  createSectionBlock,
  uniformBorder,
  type TemplateContent,
} from "@templatical/types";
import {
  mailgunTestPayload,
  renderCampaignHtml,
  renderEmailHtml,
  renderTemplateToMjml,
  sendMailgunTest,
} from "../lib/campaign-email";
import type { SectionBlockWithCustomWidths } from "../lib/column-widths";

const settings = {
  subject: "Spring update",
  fromName: "Example Foundation",
  fromEmail: "news@example.org",
  replyToEmail: "team@example.org",
  footerContent: {
    blocks: [createParagraphBlock({ content: "<p>Required footer</p>" })],
    settings: {
      width: 600,
      backgroundColor: "#ffffff",
      textColor: "#1a1a1a",
      linkUnderline: true,
      fontFamily: "Arial",
      locale: "en",
    },
  },
};
const content: TemplateContent = {
  blocks: [createParagraphBlock({ content: "<p>Message body</p>" })],
  settings: {
    width: 600,
    backgroundColor: "#ffffff",
    textColor: "#1a1a1a",
    linkUnderline: true,
    fontFamily: "Arial",
    locale: "en",
  },
};

test("campaign test email renders Templatical content and sends through Mailgun", async () => {
  let sent: FormData | undefined;
  const request = (async (
    url: string | URL | Request,
    options?: RequestInit,
  ) => {
    if (String(url).includes("/domains")) {
      return Response.json({
        total_count: 1,
        items: [
          { name: "service.example.org", state: "active", is_disabled: false },
        ],
      });
    }
    assert.equal(
      url,
      "https://api.mailgun.net/v3/service.example.org/messages",
    );
    assert.equal(
      (options?.headers as Record<string, string>).Authorization,
      `Basic ${Buffer.from("api:mg_test").toString("base64")}`,
    );
    sent = options?.body as FormData;
    return Response.json({ id: "email_123" });
  }) as typeof fetch;

  assert.deepEqual(
    mailgunTestPayload(
      settings,
      "author@example.org",
      "<p>Hello</p>",
      "service.example.org",
    ),
    {
      domain: "service.example.org",
      from: "Example Foundation <news@example.org>",
      to: "author@example.org",
      subject: "[TEST] Spring update",
      html: "<p>Hello</p>",
      replyTo: "team@example.org",
      tags: ["test"],
    },
  );

  assert.deepEqual(
    await sendMailgunTest(
      settings,
      "author@example.org",
      content,
      "mg_test",
      request,
    ),
    { id: "email_123" },
  );
  assert.match(String(sent?.get("html")), /<!doctype html>/i);
  assert.match(String(sent?.get("html")), /Required footer/);
  assert.equal(sent?.get("subject"), "[TEST] Spring update");
});

test("campaign HTML renders the required footer through a Templatical layout", async () => {
  const html = await renderCampaignHtml(content, settings.footerContent);
  assert.match(html, /Required footer/);
  assert.ok(html.indexOf("Message body") < html.indexOf("Required footer"));
  assert.throws(
    () =>
      renderCampaignHtml(content, {
        ...settings.footerContent,
        blocks: [],
      }),
    /footer content is required/i,
  );
});

test("campaign HTML uses the chosen footer after the design body", async () => {
  const chosenFooter = {
    ...settings.footerContent,
    blocks: [createParagraphBlock({ content: "<p>Chosen footer</p>" })],
  };
  const html = await renderCampaignHtml(content, chosenFooter);
  assert.match(html, /Chosen footer/);
  assert.doesNotMatch(html, /Required footer/);
  assert.ok(html.indexOf("Message body") < html.indexOf("Chosen footer"));
});

test("campaign test email requires Mailgun configuration", async () => {
  await assert.rejects(
    sendMailgunTest(settings, "author@example.org", content, ""),
    /MAILGUN_API_KEY/,
  );
});

test("fundraising page merge tags survive rendering as clickable links", async () => {
  const html = await renderCampaignHtml(
    {
      ...content,
      blocks: [
        createParagraphBlock({
          content:
            '<p><a href="{{contact.FunraisinFundraisingUrl}}">Your fundraising page</a></p>',
        }),
      ],
    },
    settings.footerContent,
  );
  assert.match(html, /href="\{\{contact\.FunraisinFundraisingUrl\}\}"/);
  const { prepareBroadcastHtml, prepareServiceNoticeHtml } =
    await import("../lib/campaign-sends");
  assert.match(
    prepareBroadcastHtml(html),
    /href="%recipient\.FunraisinFundraisingUrl%"/,
  );
  const personalized = prepareServiceNoticeHtml(html, {
    email: "sam@example.org",
    name: "Sam",
    data: {
      FunraisinFundraisingUrl: "https://example.org/fundraisers/sam/walk",
    },
  });
  assert.match(
    personalized,
    /href="https:\/\/example.org\/fundraisers\/sam\/walk"/,
  );
});

test("no footer renders and test-sends only the email design", async () => {
  const html = await renderCampaignHtml(content, null);
  assert.match(html, /Message body/);
  assert.doesNotMatch(html, /Required footer|Chosen footer/);
  let sentHtml = "";
  const request = (async (url: unknown, options?: RequestInit) => {
    if (String(url).includes("/domains")) {
      return Response.json({
        total_count: 1,
        items: [
          { name: "service.example.org", state: "active", is_disabled: false },
        ],
      });
    }
    sentHtml = String((options?.body as FormData).get("html"));
    return Response.json({ id: "no-footer-test" });
  }) as typeof fetch;
  await sendMailgunTest(
    { ...settings, footerContent: null },
    "author@example.org",
    content,
    "mg_test",
    request,
  );
  assert.match(sentHtml, /Message body/);
  assert.doesNotMatch(sentHtml, /Required footer/);
});

test("custom fmColumnWidths renders exact MJML column widths and maintains parity with built-in renderSection", async () => {
  const { renderToMjml } = await import("@templatical/renderer");

  const richSection = createSectionBlock({
    columns: "2",
    stackOnMobile: false,
    styles: {
      padding: { top: 12, right: 16, bottom: 12, left: 16 },
      backgroundColor: "#f8fafc",
    },
    border: uniformBorder({ width: 1, style: "solid", color: "#cbd5e1" }),
    borderRadius: 8,
    visibility: { desktop: true, mobile: false },
    wrapper: {
      backgroundColor: "#e2e8f0",
      padding: { top: 10, right: 10, bottom: 10, left: 10 },
      borderRadius: 4,
    },
    children: [
      [
        createParagraphBlock({
          content: "<p>Left column</p>",
          displayCondition: {
            label: "Member",
            before: "{% if member %}",
            after: "{% endif %}",
          },
        }),
      ],
      [createParagraphBlock({ content: "<p>Right column</p>" })],
    ],
  });

  // Parity guard: custom renderer on [50, 50] must match Templatical's built-in renderSection byte-for-byte.
  const nativeContent: TemplateContent = {
    settings: { ...content.settings, direction: "rtl" },
    blocks: [richSection],
  };
  const customEqualSection: SectionBlockWithCustomWidths = {
    ...richSection,
    fmColumnWidths: [50, 50],
  };
  const nativeMjml = await renderToMjml(nativeContent, {
    allowHtmlBlocks: true,
  });
  const customEqualMjml = await renderTemplateToMjml({
    ...nativeContent,
    blocks: [customEqualSection],
  });
  assert.equal(customEqualMjml, nativeMjml);

  // Arbitrary 2- and 3-column percentages compile cleanly under strict MJML validation.
  const customTwoCol: SectionBlockWithCustomWidths = {
    ...createSectionBlock({
      columns: "2",
      children: [
        [createParagraphBlock({ content: "<p>Narrow left</p>" })],
        [createParagraphBlock({ content: "<p>Wide right</p>" })],
      ],
    }),
    fmColumnWidths: [28, 72],
  };
  const customThreeCol: SectionBlockWithCustomWidths = {
    ...createSectionBlock({
      columns: "3",
      children: [
        [createParagraphBlock({ content: "<p>Col 1</p>" })],
        [createParagraphBlock({ content: "<p>Col 2</p>" })],
        [createParagraphBlock({ content: "<p>Col 3</p>" })],
      ],
    }),
    fmColumnWidths: [25, 50, 25],
  };
  const staleThreeCol: SectionBlockWithCustomWidths = {
    ...createSectionBlock({
      columns: "3",
      children: [[], [], []],
    }),
    fmColumnWidths: [30, 70],
  };

  const customContent: TemplateContent = {
    ...content,
    blocks: [customTwoCol, customThreeCol, staleThreeCol],
  };
  const mjml = await renderTemplateToMjml(customContent);
  assert.match(mjml, /<mj-column width="28%">/);
  assert.match(mjml, /<mj-column width="72%">/);
  assert.match(mjml, /<mj-column width="25%">/);
  assert.match(mjml, /<mj-column width="50%">/);
  // Stale 2-element widths on a 3-column section fall back to native 33.33%.
  assert.match(mjml, /<mj-column width="33\.33%">/);

  const html = await renderEmailHtml(customContent);
  assert.match(html, /Narrow left/);
  assert.match(html, /Col 2/);
});
