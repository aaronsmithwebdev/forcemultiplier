import { parse, serialize } from "parse5";
import type { Block, TemplateContent } from "@templatical/types";
import { rewriteArchiveImages } from "./archive-images";
import {
  DEFAULT_CONTACT_MERGE_TAG_FALLBACKS,
  findConstantContactMergeTags,
  formatContactMergeTag,
  validateMergeTagFallback,
} from "./template-merge-tags";

const CONSTANT_CONTACT_FIELD_MAP: Record<string, string> = {
  firstname: "FirstName",
  first_name: "FirstName",
  lastname: "LastName",
  last_name: "LastName",
  email: "Email",
  emailaddress: "Email",
  email_address: "Email",
};

function mapConstantContactField(raw: string) {
  return CONSTANT_CONTACT_FIELD_MAP[raw.trim().toLowerCase()] ?? null;
}

function normalizeSpace(value: string) {
  return value.replace(/\u00a0/g, " ");
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function convertConstantContactMergeTags(input: string) {
  if (!input.includes("[[")) {
    return {
      text: input,
      converted: 0,
      notes: [] as string[],
      unconverted: [] as string[],
    };
  }
  let converted = 0;
  const notes: string[] = [];

  const formatConvertedTag = (field: string, fallback?: string) => {
    if (fallback === "") return `{{contact.${field}|}}`;
    return formatContactMergeTag(field, fallback);
  };

  // 1. Conditional blocks: [[IF firstName IS NOTEMPTY]]Hello [[firstName]][[ELSE]]Hello friend[[ENDIF]]
  let text = input.replace(
    /\[\[\s*IF\s+([A-Za-z_][A-Za-z0-9_.]*)\s+IS\s+NOTEMPTY\s*\]\]([\s\S]*?)(?:\[\[\s*ELSE\s*\]\]([\s\S]*?))?\[\[\s*ENDIF\s*\]\]/gi,
    (full, rawField: string, thenPart: string, elsePart?: string) => {
      const mapped = mapConstantContactField(rawField);
      if (!mapped) return full;
      const fieldTagRe = new RegExp(
        `\\[\\[\\s*${escapeRegex(rawField)}(?:\\s+OR\\s+(?:"([^"]*)"|'([^']*)'))?\\s*\\]\\]`,
        "i",
      );
      const tagMatch = fieldTagRe.exec(thenPart);
      if (!tagMatch) return full;

      const before = thenPart.slice(0, tagMatch.index);
      const after = thenPart.slice(tagMatch.index + tagMatch[0].length);
      const inlineFallback = tagMatch[1] ?? tagMatch[2];
      const normBefore = normalizeSpace(before);
      const normAfter = normalizeSpace(after);
      const normElse =
        elsePart !== undefined ? normalizeSpace(elsePart) : undefined;
      const defaultFallback = DEFAULT_CONTACT_MERGE_TAG_FALLBACKS[mapped];

      if (normElse !== undefined) {
        if (
          normElse.startsWith(normBefore) &&
          normElse.endsWith(normAfter) &&
          normElse.length >= normBefore.length + normAfter.length
        ) {
          const candidate = normElse
            .slice(
              normBefore.length,
              normAfter.length
                ? normElse.length - normAfter.length
                : normElse.length,
            )
            .trim();
          if (candidate && !validateMergeTagFallback(candidate)) {
            converted++;
            return `${before}${formatConvertedTag(mapped, candidate)}${after}`;
          }
          if (!candidate) {
            converted++;
            if (normBefore.trim()) {
              const fallback = defaultFallback ?? "";
              const replacement = `${before}${formatConvertedTag(mapped, fallback)}${after}`;
              notes.push(
                `Converted Constant Contact conditional greeting to "${replacement.trim()}" (click the merge tag to customise the fallback text).`,
              );
              return replacement;
            }
            return `${before}${formatConvertedTag(mapped, "")}${after}`;
          }
        }

        if (
          normElse.endsWith(normAfter) &&
          normElse
            .slice(
              0,
              normAfter.length
                ? normElse.length - normAfter.length
                : normElse.length,
            )
            .trimEnd() === normBefore.trimEnd()
        ) {
          converted++;
          const fallback = defaultFallback ?? "";
          const replacement = `${before}${formatConvertedTag(mapped, fallback)}${after}`;
          notes.push(
            `Converted Constant Contact conditional greeting to "${replacement.trim()}" because Resend broadcasts use a fallback word instead of IF/ELSE blocks (click the merge tag to change "${fallback || "the fallback"}").`,
          );
          return replacement;
        }

        if (!normBefore.trim() && !normAfter.trim()) {
          const candidate = normElse.trim();
          if (!candidate || !validateMergeTagFallback(candidate)) {
            converted++;
            return `${before}${formatConvertedTag(mapped, candidate)}${after}`;
          }
        }

        converted++;
        const fallback =
          inlineFallback !== undefined &&
          !validateMergeTagFallback(normalizeSpace(inlineFallback).trim())
            ? normalizeSpace(inlineFallback).trim()
            : defaultFallback;
        const replacement = `${before}${formatConvertedTag(mapped, fallback)}${after}`;
        notes.push(
          `Converted Constant Contact conditional block (fallback "${normElse.trim()}") to "${replacement.trim()}". Review and edit the fallback text if needed.`,
        );
        return replacement;
      }

      converted++;
      const fallback =
        inlineFallback !== undefined &&
        !validateMergeTagFallback(normalizeSpace(inlineFallback).trim())
          ? normalizeSpace(inlineFallback).trim()
          : defaultFallback;
      const replacement = `${before}${formatConvertedTag(mapped, fallback)}${after}`;
      notes.push(
        `Converted Constant Contact conditional block to "${replacement.trim()}". Review and edit the fallback text if needed.`,
      );
      return replacement;
    },
  );

  // 2. Inline OR fallbacks: [[firstName OR "Valued Supporter"]]
  text = text.replace(
    /\[\[\s*([A-Za-z_][A-Za-z0-9_.]*)\s+OR\s+(?:"([^"]*)"|'([^']*)')\s*\]\]/gi,
    (full, rawField: string, doubleQuoted?: string, singleQuoted?: string) => {
      const mapped = mapConstantContactField(rawField);
      if (!mapped) return full;
      const fallback = normalizeSpace(
        doubleQuoted ?? singleQuoted ?? "",
      ).trim();
      if (fallback && validateMergeTagFallback(fallback)) return full;
      converted++;
      return formatConvertedTag(mapped, fallback);
    },
  );

  // 3. Plain tags: [[firstName]], [[LASTNAME]], [[emailAddress]]
  text = text.replace(
    /\[\[\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\]\]/g,
    (full, rawField: string) => {
      const mapped = mapConstantContactField(rawField);
      if (!mapped) return full;
      converted++;
      return formatContactMergeTag(mapped);
    },
  );

  return {
    text,
    converted,
    notes: [...new Set(notes)],
    unconverted: findConstantContactMergeTags(text),
  };
}

type Node = {
  tagName?: string;
  nodeName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
};

const discarded = new Set([
  "script",
  "noscript",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "textarea",
  "select",
  "button",
  "video",
  "audio",
  "source",
  "svg",
  "math",
  "link",
  "meta",
  "base",
  "template",
]);

export function prepareArchiveForConversion(
  html: string,
  images: ReadonlyMap<string, string>,
) {
  const trustedImages = new Set(images.values());
  const rewritten = rewriteArchiveImages(html, images).html;
  const document = parse(rewritten);
  let removedImages = 0;
  let convertedMergeTags = 0;
  const mergeTagNotes = new Set<string>();
  const unconvertedMergeTags = new Set<string>();
  const cleanCss = (css: string) =>
    css
      .replace(/@import[^;]+;?/gi, "")
      .replace(
        /url\(\s*(['"]?)(.*?)\1\s*\)/gi,
        (_match, _quote, url: string) =>
          trustedImages.has(url.trim()) ? `url("${url.trim()}")` : "none",
      );
  const visit = (node: Node, inStyle = false) => {
    node.childNodes = node.childNodes?.filter((child) => {
      if (discarded.has(child.tagName || "")) return false;
      if (child.tagName === "img") {
        const src = child.attrs?.find((attr) => attr.name === "src")?.value;
        if (!src || !trustedImages.has(src)) {
          removedImages++;
          return false;
        }
      }
      return true;
    });
    node.attrs = node.attrs?.filter((attr) => {
      if (
        /^on/i.test(attr.name) ||
        ["srcdoc", "srcset", "formaction"].includes(attr.name)
      )
        return false;
      if (attr.name === "href")
        return /^(https?:\/\/|mailto:|tel:|#)/i.test(attr.value.trim());
      if (attr.name === "background") return trustedImages.has(attr.value);
      if (attr.name === "src" && node.tagName !== "img") return false;
      if (attr.name === "style") attr.value = cleanCss(attr.value);
      return true;
    });
    if (node.nodeName === "#text" && node.value) {
      if (inStyle) node.value = cleanCss(node.value);
      else if (node.value.includes("[[")) {
        const result = convertConstantContactMergeTags(node.value);
        node.value = result.text;
        convertedMergeTags += result.converted;
        for (const note of result.notes) mergeTagNotes.add(note);
        for (const tag of result.unconverted) unconvertedMergeTags.add(tag);
      }
    }
    for (const child of node.childNodes || [])
      visit(child, node.tagName === "style");
  };
  visit(document as Node);
  return {
    html: serialize(document),
    removedImages,
    convertedMergeTags,
    mergeTagNotes: [...mergeTagNotes],
    unconvertedMergeTags: [...unconvertedMergeTags],
  };
}

export function combineImportedParagraphs(content: TemplateContent) {
  for (const section of content.blocks) {
    if (section.type !== "section") continue;
    for (const column of section.children) {
      for (let index = 1; index < column.length;) {
        const previous = column[index - 1];
        const current = column[index];
        if (
          previous.type !== "paragraph" ||
          current.type !== "paragraph" ||
          previous.visibility ||
          current.visibility ||
          previous.displayCondition ||
          current.displayCondition ||
          previous.styles.backgroundColor !== current.styles.backgroundColor ||
          previous.styles.padding.left !== current.styles.padding.left ||
          previous.styles.padding.right !== current.styles.padding.right ||
          !/^<p(?:\s|>)/i.test(current.content) ||
          !/<\/p>$/i.test(previous.content)
        ) {
          index++;
          continue;
        }
        const gap = previous.styles.padding.bottom + current.styles.padding.top;
        if (
          previous.paragraphSpacing !== undefined &&
          previous.paragraphSpacing !== gap
        ) {
          index++;
          continue;
        }
        previous.content += current.content;
        previous.paragraphSpacing = gap;
        previous.styles = {
          ...previous.styles,
          padding: {
            ...previous.styles.padding,
            bottom: current.styles.padding.bottom,
          },
        };
        column.splice(index, 1);
      }
    }
  }
  return content;
}

export function normalizeImportedTitleColors(
  content: TemplateContent,
  freshImport = false,
) {
  const visit = (block: Block) => {
    if (block.type === "section") {
      for (const column of block.children)
        for (const child of column) visit(child);
    } else if (block.type === "wrapper") {
      for (const child of block.children) visit(child);
    } else if (block.type === "title") {
      // shortcut: Single-span plain-text headings cover this import; parse rich markup if needed.
      const match = /^<p><span style="([^"]+)">([^<]*)<\/span><\/p>$/.exec(
        block.content,
      );
      if (!match) return;
      const styles = match[1]
        .split(";")
        .map((style) => style.trim())
        .filter(Boolean);
      const colorStyle = styles
        .filter((style) => /^color\s*:/i.test(style))
        .at(-1);
      if (!colorStyle) return;
      const rawColor = colorStyle.replace(/^color\s*:\s*/i, "");
      const rgb =
        /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(
          rawColor,
        );
      const color =
        rgb && rgb.slice(1).every((value) => Number(value) <= 255)
          ? `#${rgb
              .slice(1)
              .map((value) => Number(value).toString(16).padStart(2, "0"))
              .join("")}`
          : /^#[\da-f]{6}$/i.test(rawColor)
            ? rawColor.toLowerCase()
            : /^#[\da-f]{3}$/i.test(rawColor)
              ? `#${[...rawColor.slice(1)]
                  .map((value) => value + value)
                  .join("")
                  .toLowerCase()}`
              : null;
      if (!color) return;
      if (
        freshImport ||
        !block.color ||
        block.color.toLowerCase() === "#1a1a1a"
      )
        block.color = color;
      const remaining = styles.filter((style) => !/^color\s*:/i.test(style));
      block.content = remaining.length
        ? `<p><span style="${remaining.join("; ")};">${match[2]}</span></p>`
        : `<p>${match[2]}</p>`;
    }
  };
  for (const block of content.blocks) visit(block);
  return content;
}
