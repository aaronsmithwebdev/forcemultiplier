import assert from "node:assert/strict";
import test from "node:test";
import { createParagraphBlock, type TemplateContent } from "@templatical/types";
import { db } from "../lib/db";
import { campaignThumbnailHtml } from "../lib/campaigns";

const settings = {
  width: 600,
  backgroundColor: "#ffffff",
  textColor: "#1a1a1a",
  linkUnderline: true,
  fontFamily: "Arial",
  locale: "en",
};
const design = (text: string): TemplateContent => ({
  blocks: [createParagraphBlock({ content: `<p>${text}</p>` })],
  settings,
});

test("campaign thumbnail reflects the latest saved design and footer", async (t) => {
  const original = db.campaign.findUnique;
  let content = design("First design");
  db.campaign.findUnique = t.mock.fn(async () => ({
    content,
    footer: { content: design("Campaign footer") },
    sourceArchiveId: null,
  })) as unknown as typeof db.campaign.findUnique;
  t.after(() => {
    db.campaign.findUnique = original;
  });

  const first = await campaignThumbnailHtml("campaign-1");
  assert.match(first, /First design/);
  assert.match(first, /Campaign footer/);

  content = design("Saved design");
  const refreshed = await campaignThumbnailHtml("campaign-1");
  assert.match(refreshed, /Saved design/);
  assert.doesNotMatch(refreshed, /First design/);
});
