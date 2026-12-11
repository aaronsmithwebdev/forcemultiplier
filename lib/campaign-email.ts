import mjml2html from "mjml";
import {
  isSection,
  toBorderDeclarations,
  toBorderRadiusCss,
  type Block,
  type TemplateContent,
} from "@templatical/types";
import { AppError } from "./errors";
import { footerLayout } from "./email-layout";
import {
  mailgunStatus,
  resolveMailgunSendingDomain,
  sendMailgunMessage,
} from "./mailgun";
import { renderCustomBlockHtml } from "./custom-social-icons";
import { appUrl } from "./security";
import {
  formatColumnWidthPct,
  getValidCustomColumnWidths,
  type SectionBlockWithCustomWidths,
} from "./column-widths";

export type CampaignEmailSettings = {
  subject: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  footerContent: TemplateContent | null;
};

export function mailgunTestPayload(
  settings: CampaignEmailSettings,
  recipient: string,
  html: string,
  domain: string,
) {
  return {
    domain,
    from: `${settings.fromName} <${settings.fromEmail}>`,
    to: recipient,
    subject: `[TEST] ${settings.subject}`,
    html,
    replyTo: settings.replyToEmail,
    tags: ["test"],
  };
}

function wrapDisplayCondition(block: Block, rendered: string): string {
  if (rendered === "" || !block.displayCondition) return rendered;
  return `<mj-raw>${block.displayCondition.before}</mj-raw>\n${rendered}\n<mj-raw>${block.displayCondition.after}</mj-raw>`;
}

export async function renderTemplateToMjml(
  content: TemplateContent,
  layout?: TemplateContent,
) {
  const {
    RenderContext,
    escapeAttr,
    getCssClassAttr,
    isHiddenOnAll,
    renderBlock,
    renderToMjml,
    toPaddingString,
  } = await import("@templatical/renderer");

  return renderToMjml(content, {
    allowHtmlBlocks: true,
    layout,
    renderCustomBlock: async (block) =>
      renderCustomBlockHtml(block, appUrl()) ?? "",
    blockRenderers: {
      section: (block, context) => {
        const section = block as SectionBlockWithCustomWidths;
        const customWidths = getValidCustomColumnWidths(section);
        if (!customWidths) {
          // Delegate untouched sections straight to Templatical's built-in section renderer.
          const { section: _ignored, ...restRenderers } =
            context.blockRenderers;
          const fallbackContext = new RenderContext(
            context.containerWidth,
            context.customFonts,
            context.defaultFallbackFont,
            context.allowHtmlBlocks,
            context.customBlockHtml,
            context.socialIconsBaseUrl,
            restRenderers,
            context.contentDirection,
          );
          return renderBlock(block, fallbackContext);
        }

        // ponytail: Mirrors @templatical/renderer's renderSection for fmColumnWidths; parity test guards SDK upgrades.
        if (isHiddenOnAll(section)) return "";
        const padding = toPaddingString(section.styles.padding);
        const bgColor = section.styles.backgroundColor
          ? ` background-color="${escapeAttr(section.styles.backgroundColor)}"`
          : "";
        const visibilityAttr = getCssClassAttr(section);
        const borderRadius = toBorderRadiusCss(section.borderRadius);
        const borderRadiusAttrStr =
          borderRadius !== null ? ` border-radius="${borderRadius}"` : "";
        const borderAttrStr = Object.entries(
          toBorderDeclarations(section.border),
        )
          .map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
          .join("");
        const dirAttr =
          context.contentDirection === "rtl" ? ' direction="rtl"' : "";

        const columnsContent: string[] = [];
        for (let index = 0; index < customWidths.length; index++) {
          const column = section.children[index] ?? [];
          const widthPct = customWidths[index];
          const widthAttr = formatColumnWidthPct(widthPct);
          const columnWidthPx = Math.floor(
            (context.containerWidth * widthPct) / 100,
          );
          const filteredColumn = column.filter(
            (child) =>
              (context.allowHtmlBlocks || child.type !== "html") &&
              !isSection(child),
          );
          const columnContext = context.withContainerWidth(columnWidthPx);
          const columnBlocks = filteredColumn
            .map((child) =>
              wrapDisplayCondition(child, renderBlock(child, columnContext)),
            )
            .filter((value) => value !== "")
            .join("\n");
          const columnInner =
            columnBlocks === "" ? "<mj-text>&nbsp;</mj-text>" : columnBlocks;
          columnsContent.push(
            `<mj-column width="${widthAttr}">\n${columnInner}\n</mj-column>`,
          );
        }
        const columnsMarkup = columnsContent.join("\n");
        const body =
          section.stackOnMobile === false && columnsContent.length > 1
            ? `<mj-group${dirAttr}>\n${columnsMarkup}\n</mj-group>`
            : columnsMarkup;
        return `<mj-section${bgColor} padding="${padding}"${borderAttrStr}${borderRadiusAttrStr}${visibilityAttr}${dirAttr}>\n${body}\n</mj-section>`;
      },
    },
  });
}

export async function renderEmailHtml(
  content: TemplateContent,
  layout?: TemplateContent,
) {
  const mjml = await renderTemplateToMjml(content, layout);
  const result = await mjml2html(mjml, { validationLevel: "strict" });
  if (result.errors.length)
    throw new AppError(
      `Email rendering failed: ${result.errors[0]?.formattedMessage || "Invalid email content."}`,
      422,
    );
  return result.html;
}

export function renderCampaignHtml(
  content: TemplateContent,
  footer: TemplateContent | null,
) {
  return renderEmailHtml(content, footerLayout(content, footer));
}

export async function sendMailgunTest(
  settings: CampaignEmailSettings,
  recipient: string,
  content: TemplateContent,
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
  sendingDomain?: string,
) {
  if (!key?.trim())
    throw new AppError(
      "Mailgun is not configured. Add MAILGUN_API_KEY, then try again.",
      409,
    );
  const html = await renderCampaignHtml(content, settings.footerContent);
  return sendMailgunTestHtml(
    settings,
    recipient,
    html,
    key,
    request,
    sendingDomain,
  );
}

export async function sendMailgunTestHtml(
  settings: CampaignEmailSettings,
  recipient: string,
  html: string,
  key = process.env.MAILGUN_API_KEY,
  request: typeof fetch = fetch,
  sendingDomain?: string,
) {
  if (!key?.trim())
    throw new AppError(
      "Mailgun is not configured. Add MAILGUN_API_KEY, then try again.",
      409,
    );
  let domain = sendingDomain;
  if (!domain) {
    const status = await mailgunStatus(key, request);
    domain =
      resolveMailgunSendingDomain(
        settings.fromEmail,
        "service",
        status.domains,
      ) ?? undefined;
  }
  if (!domain)
    throw new AppError(
      "The From email must align with a verified Mailgun sending domain.",
      409,
    );
  return sendMailgunMessage(
    mailgunTestPayload(settings, recipient, html, domain),
    key,
    request,
  );
}
