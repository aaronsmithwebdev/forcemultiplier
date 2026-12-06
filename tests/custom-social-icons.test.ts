import assert from "node:assert/strict";
import test from "node:test";
import {
  createCustomBlock,
  createParagraphBlock,
  type TemplateContent,
} from "@templatical/types";
import {
  CUSTOM_SOCIAL_BLOCK,
  contrastingGlyphColor,
  normalizeHexColor,
  renderCustomSocialIconsHtml,
} from "../lib/custom-social-icons";
import { renderCampaignHtml } from "../lib/campaign-email";
import {
  GET as getSocialIcon,
  HEAD as headSocialIcon,
} from "../app/api/social-icon/[style]/[color]/[platform]/route";

const baseSettings: TemplateContent["settings"] = {
  width: 600,
  backgroundColor: "#ffffff",
  textColor: "#1a1a1a",
  linkUnderline: true,
  fontFamily: "Arial",
  locale: "en",
};

test("normalizes hex colors and picks contrasting badge glyph colors", () => {
  assert.equal(normalizeHexColor("#FFF"), "ffffff");
  assert.equal(normalizeHexColor("1d3029"), "1d3029");
  assert.equal(normalizeHexColor("#zzzzzz"), null);
  assert.equal(normalizeHexColor("#12"), null);

  assert.equal(contrastingGlyphColor("ffffff"), "#111827");
  assert.equal(contrastingGlyphColor("1d3029"), "#ffffff");
});

test("renders email-safe table HTML for custom color social icons and rejects unsafe URLs", () => {
  const html = renderCustomSocialIconsHtml(
    {
      icons: [
        { platform: "facebook", url: "https://facebook.com/mito" },
        { platform: "twitter", url: "javascript:alert(1)" },
        { platform: "instagram", url: "" },
      ],
      color: "#FFF",
      iconStyle: "plain",
      iconSize: "medium",
      spacing: 12,
      align: "center",
    },
    "https://mail.example.org",
  );

  assert.match(
    html,
    /src="https:\/\/mail\.example\.org\/api\/social-icon\/plain\/ffffff\/facebook\.png"/,
  );
  assert.match(html, /href="https:\/\/facebook\.com\/mito"/);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /padding:0 12px 0 0/);
  assert.match(html, /padding:0 0px 0 0/);
});

test("custom social block renders in campaign footer through MJML strict compilation", async () => {
  const previousAppUrl = process.env.APP_URL;
  process.env.APP_URL = "https://mail.example.org";
  try {
    const socialBlock = createCustomBlock(CUSTOM_SOCIAL_BLOCK);
    socialBlock.fieldValues = {
      ...socialBlock.fieldValues,
      color: "#ffffff",
      iconStyle: "outlined",
      iconSize: "large",
      icons: [
        { platform: "facebook", url: "https://facebook.com/mito" },
        { platform: "linkedin", url: "https://linkedin.com/company/mito" },
      ],
    };

    const html = await renderCampaignHtml(
      {
        settings: baseSettings,
        blocks: [createParagraphBlock({ content: "<p>Hello supporters</p>" })],
      },
      {
        settings: baseSettings,
        blocks: [socialBlock],
      },
    );

    assert.match(html, /Hello supporters/);
    assert.match(
      html,
      /https:\/\/mail\.example\.org\/api\/social-icon\/outlined\/ffffff\/facebook\.png/,
    );
    assert.match(
      html,
      /https:\/\/mail\.example\.org\/api\/social-icon\/outlined\/ffffff\/linkedin\.png/,
    );
    assert.match(html, /width="48"/);
  } finally {
    if (previousAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousAppUrl;
  }
});

test("social icon API route generates valid PNGs for arbitrary colors and validates params", async () => {
  const okRes = await getSocialIcon(
    new Request(
      "http://localhost:3000/api/social-icon/plain/ffffff/facebook.png",
    ),
    {
      params: Promise.resolve({
        style: "plain",
        color: "ffffff",
        platform: "facebook.png",
      }),
    },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("content-type"), "image/png");
  assert.match(okRes.headers.get("cache-control") ?? "", /immutable/);
  const buf = Buffer.from(await okRes.arrayBuffer());
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

  const badgeRes = await getSocialIcon(
    new Request(
      "http://localhost:3000/api/social-icon/circle/1d3029/instagram.png",
    ),
    {
      params: Promise.resolve({
        style: "circle",
        color: "1d3029",
        platform: "instagram.png",
      }),
    },
  );
  assert.equal(badgeRes.status, 200);
  const badgeBuf = Buffer.from(await badgeRes.arrayBuffer());
  assert.equal(badgeBuf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

  const headRes = await headSocialIcon(
    new Request(
      "http://localhost:3000/api/social-icon/outlined/fff/twitter.png",
      { method: "HEAD" },
    ),
    {
      params: Promise.resolve({
        style: "outlined",
        color: "fff",
        platform: "twitter.png",
      }),
    },
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("content-type"), "image/png");
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  const badColor = await getSocialIcon(
    new Request(
      "http://localhost:3000/api/social-icon/plain/nothex/facebook.png",
    ),
    {
      params: Promise.resolve({
        style: "plain",
        color: "nothex",
        platform: "facebook.png",
      }),
    },
  );
  assert.equal(badColor.status, 400);

  const badPlatform = await getSocialIcon(
    new Request(
      "http://localhost:3000/api/social-icon/plain/ffffff/unknown.png",
    ),
    {
      params: Promise.resolve({
        style: "plain",
        color: "ffffff",
        platform: "unknown.png",
      }),
    },
  );
  assert.equal(badPlatform.status, 404);
});
