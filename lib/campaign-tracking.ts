import { createHash, createHmac } from "node:crypto";
import { parse, serialize } from "parse5";
import { db } from "./db";
import { AppError } from "./errors";
import { appUrl } from "./security";

export const TRACKING_PIXEL_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

export const APPLE_EGRESS_FEED_URL =
  "https://mask-api.icloud.com/egress-ip-ranges.csv";
export const APPLE_FEED_ID = "apple_icloud_relay";

const APPLE_DIRECT_CIDRS = [
  "17.0.0.0/8",
  "2620:149::/32",
  "2a01:b740::/32",
  "2403:300::/32",
];

// Fallback Apple iCloud Private Relay / MPP egress ranges used until the official CSV feed is fetched.
const APPLE_RELAY_FALLBACK_CIDRS = [
  "104.28.0.0/16",
  "172.224.0.0/12",
  "2a09:bac0::/29",
  "2606:54c0::/32",
];

const FEED_MEMORY_TTL_MS = 6 * 3_600_000;
const FEED_DB_TTL_MS = 24 * 3_600_000;
const INSTANT_ACTION_MS = 3_000;
const FAST_MULTI_LINK_MS = 3_000;
const BROAD_MULTI_LINK_MS = 10_000;
const IP_SWEEP_WINDOW_MS = 5_000;

export type TrackingClassification =
  | "human"
  | "apple_mpp"
  | "bot_scanner"
  | "bot_burst"
  | "prefetch"
  | "unverified_provider";

export type TrackingReason =
  | "head_request"
  | "prefetch_header"
  | "scanner_ua"
  | "apple_mpp_ua"
  | "apple_ip"
  | "apple_private_relay"
  | "missing_ua"
  | "generic_or_missing_ua"
  | "instant_open"
  | "instant_click"
  | "multi_link_burst"
  | "ip_sweep_burst"
  | "resend_open_no_ua"
  | null;

export type ClassificationResult = {
  classification: TrackingClassification;
  reason: TrackingReason;
  ipPrefix: string | null;
};

export type RequestMeta = {
  method: string;
  userAgent: string;
  ip: string | null;
  headers: Pick<Headers, "get">;
  occurredAt?: Date;
};

export type TrackedLinkDefinition = {
  id: string;
  position: number;
  url: string;
  label: string;
  dynamicField: string | null;
};

// Known security gateways, link checkers, headless browsers, scripts, and crawlers.
// Intentionally excludes GoogleImageProxy and YahooMailProxy on opens because those fetch on real user open.
const SCANNER_UA_PATTERN =
  /proofpoint|mimecast|barracuda|bingpreview|safelinks|microsoftoffice|ms-office|defender|ironport|sophos|trendmicro|symantec|mcafee|fireeye|checkpoint|forcepoint|zscaler|fortimail|spamassassin|amavis|clamav|virustotal|urlscan|netcraft|quttera|phishtank|openphish|mailscanner|securityscanner|safebrowsing|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|curl\/|wget\/|python-requests|python-urllib|aiohttp|httpx|go-http-client|java\/|apache-httpclient|okhttp|axios\/|node-fetch|undici|libwww-perl|ruby|php\/|postmanruntime|insomnia|slackbot|discordbot|whatsapp|facebookexternalhit|facebot|twitterbot|linkedinbot|telegrambot|skypeuripreview|viber|applebot|googlebot|bingbot|yandexbot|bytespider|ahrefsbot|semrushbot|mj12bot|dotbot|datadog|uptimerobot|pingdom|censys|shodan|linkpreview|linkchecker|validator|crawler|spider|\bbot\b/i;

const REAL_OPEN_PROXY_UA_PATTERN = /googleimageproxy|yahoomailproxy/i;

const PREFETCH_HEADER_PATTERN = /prefetch|preview|prerender/i;

function hmacKey() {
  const value = process.env.APP_ENCRYPTION_KEY ?? "";
  if (!/^[a-f0-9]{64}$/i.test(value))
    throw new AppError("Run npm run setup to configure encryption.", 503);
  return Buffer.from(value, "hex");
}

// Stable per-email HMAC token (22 base64url chars, zero PII, collision-free across concurrent sends).
export function recipientTrackingKey(email: string) {
  return createHmac("sha256", hmacKey())
    .update(`fm-recipient-track-v1:${email.trim().toLowerCase()}`)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

export function hashTrackingIp(ip: string | null) {
  if (!ip) return null;
  try {
    return createHmac("sha256", hmacKey())
      .update(`fm-track-ip-v1:${ip}`)
      .digest("hex")
      .slice(0, 32);
  } catch {
    return createHash("sha256").update(ip).digest("hex").slice(0, 32);
  }
}

export function campaignLinkId(sendId: string, url: string) {
  return createHash("sha256")
    .update(`fm-link-v1:${sendId}:${url}`)
    .digest()
    .subarray(0, 10)
    .toString("base64url");
}

// --- Pure IPv4 & IPv6 CIDR matching ---

type ParsedCidr = {
  family: 4 | 6;
  network: bigint;
  mask: bigint;
};

function parseIpv4(raw: string): bigint | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIpv6(raw: string): bigint | null {
  const normalized = raw.toLowerCase();
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) {
    const v4 = parseIpv4(mapped[1]!);
    return v4 === null ? null : (0xffffn << 32n) | v4;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let ip = raw.trim().replace(/^\[|\]$/g, "");
  // Strip IPv4 port if present (e.g. "17.1.2.3:443")
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip))
    ip = ip.slice(0, ip.lastIndexOf(":"));
  const mapped = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) ip = mapped[1]!;
  if (parseIpv4(ip) !== null) return ip;
  if (parseIpv6(ip) !== null) return ip.toLowerCase();
  return null;
}

export function parseCidr(cidr: string): ParsedCidr | null {
  const [address, prefixRaw] = cidr.trim().split("/");
  if (!address || prefixRaw === undefined || !/^\d+$/.test(prefixRaw))
    return null;
  const prefix = Number(prefixRaw);
  const v4 = parseIpv4(address);
  if (v4 !== null) {
    if (prefix < 0 || prefix > 32) return null;
    const shift = BigInt(32 - prefix);
    const mask = prefix === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << shift) - 1n);
    return { family: 4, network: v4 & mask, mask };
  }
  const v6 = parseIpv6(address);
  if (v6 !== null) {
    if (prefix < 0 || prefix > 128) return null;
    const shift = BigInt(128 - prefix);
    const mask = prefix === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << shift) - 1n);
    return { family: 6, network: v6 & mask, mask };
  }
  return null;
}

const parsedAppleDirectCidrs = APPLE_DIRECT_CIDRS.map(parseCidr).filter(
  (item): item is ParsedCidr => item !== null,
);
const parsedAppleFallbackCidrs = APPLE_RELAY_FALLBACK_CIDRS.map(
  parseCidr,
).filter((item): item is ParsedCidr => item !== null);

export function ipMatchesAnyCidr(ip: string, cidrs: readonly ParsedCidr[]) {
  const v4 = parseIpv4(ip);
  if (v4 !== null) {
    for (const cidr of cidrs) {
      if (cidr.family === 4 && (v4 & cidr.mask) === cidr.network) return true;
    }
    return false;
  }
  const v6 = parseIpv6(ip);
  if (v6 !== null) {
    for (const cidr of cidrs) {
      if (cidr.family === 6 && (v6 & cidr.mask) === cidr.network) return true;
    }
  }
  return false;
}

export function isIpInCidr(ip: string, cidr: string) {
  const normalized = normalizeIp(ip);
  const parsed = parseCidr(cidr);
  if (!normalized || !parsed) return false;
  return ipMatchesAnyCidr(normalized, [parsed]);
}

export function parseAppleEgressCsv(csv: string): string[] {
  const cidrs: string[] = [];
  const seen = new Set<string>();
  for (const line of csv.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const first = trimmed.split(",", 1)[0]?.trim();
    if (!first || seen.has(first)) continue;
    if (parseCidr(first)) {
      seen.add(first);
      cidrs.push(first);
    }
  }
  return cidrs;
}

// --- Apple iCloud Private Relay / MPP official CIDR feed cache ---

let cachedRelayFeed: {
  cidrs: ParsedCidr[];
  loadedAt: number;
  fetchedAt: Date | null;
} | null = null;
let inflightFeedRefresh: Promise<void> | null = null;

export async function refreshAppleIpFeed(request: typeof fetch = fetch) {
  const response = await request(APPLE_EGRESS_FEED_URL, {
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!response.ok)
    throw new AppError(
      `Apple egress IP feed failed (${response.status}).`,
      502,
    );
  const text = await response.text();
  const cidrs = parseAppleEgressCsv(text);
  if (!cidrs.length)
    throw new AppError("Apple egress IP feed returned no valid CIDRs.", 502);
  const now = new Date();
  await db.trackingIpFeed.upsert({
    where: { id: APPLE_FEED_ID },
    create: { id: APPLE_FEED_ID, cidrs: cidrs.join("\n"), fetchedAt: now },
    update: { cidrs: cidrs.join("\n"), fetchedAt: now },
  });
  cachedRelayFeed = {
    cidrs: cidrs
      .map(parseCidr)
      .filter((item): item is ParsedCidr => item !== null),
    loadedAt: Date.now(),
    fetchedAt: now,
  };
  return { count: cidrs.length, fetchedAt: now };
}

export async function getAppleRelayCidrs(): Promise<readonly ParsedCidr[]> {
  const now = Date.now();
  if (cachedRelayFeed && now - cachedRelayFeed.loadedAt < FEED_MEMORY_TTL_MS) {
    return cachedRelayFeed.cidrs;
  }
  try {
    const row = await db.trackingIpFeed.findUnique({
      where: { id: APPLE_FEED_ID },
    });
    if (row?.cidrs) {
      const parsed = row.cidrs
        .split(/\r?\n/)
        .map(parseCidr)
        .filter((item): item is ParsedCidr => item !== null);
      if (parsed.length) {
        cachedRelayFeed = {
          cidrs: parsed,
          loadedAt: now,
          fetchedAt: row.fetchedAt,
        };
        if (
          now - row.fetchedAt.getTime() > FEED_DB_TTL_MS &&
          !inflightFeedRefresh
        ) {
          inflightFeedRefresh = refreshAppleIpFeed()
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              inflightFeedRefresh = null;
            });
        }
        return parsed;
      }
    }
  } catch {
    // Fall back to built-in Apple relay ranges when DB is unavailable.
  }
  return parsedAppleFallbackCidrs;
}

export function extractClientIp(headers: Pick<Headers, "get">): string | null {
  const candidates = [
    headers.get("x-vercel-forwarded-for"),
    headers.get("cf-connecting-ip"),
    headers.get("x-forwarded-for"),
    headers.get("x-real-ip"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    for (const token of candidate.split(",")) {
      const normalized = normalizeIp(token);
      if (normalized) return normalized;
    }
  }
  return null;
}

function hasPrefetchHeader(headers: Pick<Headers, "get">): boolean {
  for (const name of ["sec-purpose", "purpose", "x-purpose", "x-moz"]) {
    const value = headers.get(name);
    if (value && PREFETCH_HEADER_PATTERN.test(value)) return true;
  }
  return false;
}

function isBareMozillaUa(userAgent: string): boolean {
  return userAgent.trim() === "Mozilla/5.0";
}

function deltaFromReferenceMs(
  occurredAt: Date,
  deliveredAt?: Date | null,
  sentAt?: Date | null,
): number | null {
  const ref =
    deliveredAt && deliveredAt.getTime() <= occurredAt.getTime()
      ? deliveredAt
      : sentAt && sentAt.getTime() <= occurredAt.getTime()
        ? sentAt
        : null;
  if (!ref) return null;
  return occurredAt.getTime() - ref.getTime();
}

// --- Open & Click Classifiers ---

export function classifyOpenRequest(input: {
  method: string;
  userAgent: string;
  ip: string | null;
  headers: Pick<Headers, "get">;
  sentAt?: Date | null;
  deliveredAt?: Date | null;
  occurredAt?: Date;
  appleRelayCidrs?: readonly ParsedCidr[];
}): ClassificationResult {
  const occurredAt = input.occurredAt ?? new Date();
  const ua = input.userAgent.trim();
  const ip = normalizeIp(input.ip);
  const relayCidrs = input.appleRelayCidrs ?? parsedAppleFallbackCidrs;

  if (input.method.toUpperCase() === "HEAD") {
    return {
      classification: "bot_scanner",
      reason: "head_request",
      ipPrefix: null,
    };
  }
  if (hasPrefetchHeader(input.headers)) {
    return {
      classification: "prefetch",
      reason: "prefetch_header",
      ipPrefix: null,
    };
  }
  // Apple MPP signature 1: bare "Mozilla/5.0" User-Agent
  if (isBareMozillaUa(ua)) {
    return {
      classification: "apple_mpp",
      reason: "apple_mpp_ua",
      ipPrefix: "apple_mpp",
    };
  }
  // Apple MPP signature 2: Apple corporate proxy network (17.0.0.0/8, Apple IPv6)
  if (ip && ipMatchesAnyCidr(ip, parsedAppleDirectCidrs)) {
    return {
      classification: "apple_mpp",
      reason: "apple_ip",
      ipPrefix: "apple_17",
    };
  }
  // Apple MPP signature 3: Apple iCloud Private Relay / MPP egress ranges
  if (ip && ipMatchesAnyCidr(ip, relayCidrs)) {
    return {
      classification: "apple_mpp",
      reason: "apple_private_relay",
      ipPrefix: "apple_relay",
    };
  }
  if (!ua) {
    return {
      classification: "bot_scanner",
      reason: "missing_ua",
      ipPrefix: null,
    };
  }
  // Gmail (GoogleImageProxy) and Yahoo (YahooMailProxy) fetch images on real user open.
  const isTrustedHumanProxy = REAL_OPEN_PROXY_UA_PATTERN.test(ua);
  if (!isTrustedHumanProxy && SCANNER_UA_PATTERN.test(ua)) {
    return {
      classification: "bot_scanner",
      reason: "scanner_ua",
      ipPrefix: null,
    };
  }
  const deltaMs = deltaFromReferenceMs(
    occurredAt,
    input.deliveredAt,
    input.sentAt,
  );
  if (deltaMs !== null && deltaMs < INSTANT_ACTION_MS) {
    return {
      classification: "bot_scanner",
      reason: "instant_open",
      ipPrefix: null,
    };
  }
  return {
    classification: "human",
    reason: null,
    ipPrefix: isTrustedHumanProxy ? "mail_proxy" : null,
  };
}

export function classifyClickRequest(input: {
  method: string;
  userAgent: string;
  ip: string | null;
  headers: Pick<Headers, "get">;
  sentAt?: Date | null;
  deliveredAt?: Date | null;
  occurredAt?: Date;
}): ClassificationResult {
  const occurredAt = input.occurredAt ?? new Date();
  const ua = input.userAgent.trim();

  if (input.method.toUpperCase() === "HEAD") {
    return {
      classification: "bot_scanner",
      reason: "head_request",
      ipPrefix: null,
    };
  }
  if (hasPrefetchHeader(input.headers)) {
    return {
      classification: "prefetch",
      reason: "prefetch_header",
      ipPrefix: null,
    };
  }
  if (!ua || isBareMozillaUa(ua)) {
    return {
      classification: "bot_scanner",
      reason: "generic_or_missing_ua",
      ipPrefix: null,
    };
  }
  if (SCANNER_UA_PATTERN.test(ua)) {
    return {
      classification: "bot_scanner",
      reason: "scanner_ua",
      ipPrefix: null,
    };
  }
  const deltaMs = deltaFromReferenceMs(
    occurredAt,
    input.deliveredAt,
    input.sentAt,
  );
  if (deltaMs !== null && deltaMs < INSTANT_ACTION_MS) {
    return {
      classification: "bot_scanner",
      reason: "instant_click",
      ipPrefix: null,
    };
  }
  // Note: Do NOT flag iCloud Private Relay IPs on clicks; real iOS/macOS Safari users click through Private Relay.
  return {
    classification: "human",
    reason: null,
    ipPrefix: null,
  };
}

// --- HTML Instrumentation (parse5) ---

type AstNode = {
  tagName?: string;
  nodeName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: AstNode[];
  parentNode?: AstNode;
  namespaceURI?: string;
};

function extractNodeText(node: AstNode): string {
  if (node.nodeName === "#text" && node.value) return node.value;
  if (node.tagName === "img") {
    const alt = node.attrs?.find((a) => a.name === "alt")?.value?.trim();
    return alt || "";
  }
  let out = "";
  for (const child of node.childNodes || []) {
    out += " " + extractNodeText(child);
  }
  return out.replace(/\s+/g, " ").trim();
}

function defaultLabelForUrl(url: string, dynamicField: string | null): string {
  if (dynamicField === "FunraisinFundraisingUrl")
    return "Personalised fundraising page";
  try {
    const parsed = new URL(url);
    const path =
      parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
    return `${parsed.hostname}${path}`.slice(0, 120);
  } catch {
    return url.slice(0, 120);
  }
}

export function safeRedirectUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

const DYNAMIC_FUNRAISIN_URL_PATTERN =
  /^(?:\{\{\{?\s*contact\.FunraisinFundraisingUrl\s*\}?\}\}|%recipient\.FunraisinFundraisingUrl%)$/;

export function instrumentCampaignHtml(
  html: string,
  sendId: string,
  trackingPlaceholder: string,
  baseOrigin?: string,
): { html: string; links: TrackedLinkDefinition[] } {
  const origin = (baseOrigin ?? appUrl()).replace(/\/$/, "");
  const byUrl = new Map<string, TrackedLinkDefinition>();
  const links: TrackedLinkDefinition[] = [];
  let position = 0;

  const parsedDoc = parse(html);
  const document = parsedDoc as unknown as AstNode;
  let bodyNode: AstNode | null = null;

  const visit = (node: AstNode) => {
    if (node.tagName === "body") bodyNode = node;
    if (["a", "area"].includes(node.tagName || "") && node.attrs) {
      const hrefAttr = node.attrs.find((attr) => attr.name === "href");
      if (hrefAttr) {
        const rawHref = hrefAttr.value.trim();
        let trackedUrl: string | null = null;
        let dynamicField: string | null = null;

        if (DYNAMIC_FUNRAISIN_URL_PATTERN.test(rawHref)) {
          trackedUrl = "{{contact.FunraisinFundraisingUrl}}";
          dynamicField = "FunraisinFundraisingUrl";
        } else if (
          rawHref &&
          !rawHref.includes("{{") &&
          !rawHref.includes("%recipient.") &&
          !rawHref.startsWith(`${origin}/manage-email-preferences`) &&
          !rawHref.startsWith(`${origin}/api/t/`)
        ) {
          trackedUrl = safeRedirectUrl(rawHref);
        }

        if (trackedUrl) {
          const textLabel = extractNodeText(node).slice(0, 140);
          let entry = byUrl.get(trackedUrl);
          if (!entry) {
            position += 1;
            entry = {
              id: campaignLinkId(sendId, trackedUrl),
              position,
              url: trackedUrl,
              label: textLabel || defaultLabelForUrl(trackedUrl, dynamicField),
              dynamicField,
            };
            byUrl.set(trackedUrl, entry);
            links.push(entry);
          } else if (
            textLabel &&
            entry.label === defaultLabelForUrl(trackedUrl, dynamicField)
          ) {
            entry.label = textLabel;
          }
          hrefAttr.value = `${origin}/api/t/c/${encodeURIComponent(sendId)}/${encodeURIComponent(entry.id)}/${trackingPlaceholder}`;
        }
      }
    }
    for (const child of node.childNodes || []) visit(child);
  };

  visit(document);

  const pixelSrc = `${origin}/api/t/o/${encodeURIComponent(sendId)}/${trackingPlaceholder}.gif`;
  const pixelNode: AstNode = {
    nodeName: "img",
    tagName: "img",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    attrs: [
      { name: "src", value: pixelSrc },
      { name: "alt", value: "" },
      { name: "width", value: "1" },
      { name: "height", value: "1" },
      { name: "border", value: "0" },
      {
        name: "style",
        value:
          "display:block;width:1px;height:1px;border:0;margin:0;padding:0;overflow:hidden;",
      },
    ],
    childNodes: [],
  };

  const targetParent = bodyNode ?? document;
  if (!targetParent.childNodes) targetParent.childNodes = [];
  pixelNode.parentNode = targetParent;
  targetParent.childNodes.push(pixelNode);

  return {
    html: serialize(parsedDoc),
    links,
  };
}

export async function persistCampaignLinks(
  sendId: string,
  links: readonly TrackedLinkDefinition[],
) {
  if (!links.length) return;
  await db.campaignLink.createMany({
    data: links.map((link) => ({
      id: link.id,
      sendId,
      position: link.position,
      url: link.url,
      label: link.label,
      dynamicField: link.dynamicField,
    })),
    skipDuplicates: true,
  });
}

// --- Recipient Summary Synchronization (with Constant Contact Confirmed-Open-via-Click fallback) ---

export async function recomputeRecipientEngagement(
  sendId: string,
  email: string,
) {
  const events = await db.campaignTrackingEvent.findMany({
    where: { sendId, email },
    orderBy: { occurredAt: "asc" },
    select: {
      kind: true,
      classification: true,
      occurredAt: true,
    },
  });

  let humanPixelOpenedAt: Date | null = null;
  let openCount = 0;
  let proxyOpenedAt: Date | null = null;
  let proxyOpenCount = 0;
  let clickedAt: Date | null = null;
  let clickCount = 0;
  let botClickedAt: Date | null = null;
  let botClickCount = 0;
  let lastEventAt: Date | null = null;

  for (const event of events) {
    if (!lastEventAt || event.occurredAt > lastEventAt)
      lastEventAt = event.occurredAt;
    if (event.kind === "open") {
      if (event.classification === "human") {
        if (!humanPixelOpenedAt) humanPixelOpenedAt = event.occurredAt;
        openCount += 1;
      } else {
        if (!proxyOpenedAt) proxyOpenedAt = event.occurredAt;
        proxyOpenCount += 1;
      }
    } else if (event.kind === "click") {
      if (event.classification === "human") {
        if (!clickedAt) clickedAt = event.occurredAt;
        clickCount += 1;
      } else {
        if (!botClickedAt) botClickedAt = event.occurredAt;
        botClickCount += 1;
      }
    }
  }

  // Constant Contact fallback rule: a verified human click confirms an open even when
  // Apple MPP hid the open as a proxy fetch or the client blocked images.
  const openedAt = humanPixelOpenedAt ?? clickedAt;
  const openSource = humanPixelOpenedAt
    ? "pixel"
    : clickedAt
      ? "inferred_click"
      : null;

  await db.campaignRecipient.update({
    where: { sendId_email: { sendId, email } },
    data: {
      openedAt,
      openSource,
      openCount,
      proxyOpenedAt,
      proxyOpenCount,
      clickedAt,
      clickCount,
      botClickedAt,
      botClickCount,
      ...(lastEventAt ? { lastEventAt } : {}),
    },
  });
}

// --- Burst Detection & First-Party Event Recording ---

export async function detectAndReclassifyClickBursts(
  sendId: string,
  email: string,
  ipHash: string | null,
  occurredAt: Date,
): Promise<string[]> {
  const affectedEmails = new Set<string>([email]);

  // 1. Same-recipient multi-link burst (e.g., Proofpoint / Microsoft Safe Links crawling links rapidly)
  const broadSince = new Date(occurredAt.getTime() - BROAD_MULTI_LINK_MS);
  const fastSince = new Date(occurredAt.getTime() - FAST_MULTI_LINK_MS);
  const recentRecipientClicks = await db.campaignTrackingEvent.findMany({
    where: {
      sendId,
      email,
      kind: "click",
      classification: "human",
      occurredAt: { gte: broadSince, lte: occurredAt },
    },
    select: { id: true, linkId: true, occurredAt: true },
  });

  const distinctBroadLinks = new Set(
    recentRecipientClicks.map((item) => item.linkId).filter(Boolean),
  );
  const fastClicks = recentRecipientClicks.filter(
    (item) => item.occurredAt >= fastSince,
  );
  const distinctFastLinks = new Set(
    fastClicks.map((item) => item.linkId).filter(Boolean),
  );

  if (distinctBroadLinks.size >= 3 || distinctFastLinks.size >= 2) {
    const burstIds = (
      distinctBroadLinks.size >= 3 ? recentRecipientClicks : fastClicks
    ).map((item) => item.id);
    if (burstIds.length) {
      await db.campaignTrackingEvent.updateMany({
        where: { id: { in: burstIds } },
        data: { classification: "bot_burst", reason: "multi_link_burst" },
      });
    }
  }

  // 2. Cross-recipient same-IP sweep burst (enterprise security gateway scanning multiple recipients at once)
  if (ipHash) {
    const sweepSince = new Date(occurredAt.getTime() - IP_SWEEP_WINDOW_MS);
    const sameIpClicks = await db.campaignTrackingEvent.findMany({
      where: {
        sendId,
        ipHash,
        kind: "click",
        classification: "human",
        occurredAt: { gte: sweepSince, lte: occurredAt },
      },
      select: { id: true, email: true },
    });
    const distinctRecipients = new Set(sameIpClicks.map((item) => item.email));
    if (distinctRecipients.size >= 3) {
      await db.campaignTrackingEvent.updateMany({
        where: { id: { in: sameIpClicks.map((item) => item.id) } },
        data: { classification: "bot_burst", reason: "ip_sweep_burst" },
      });
      for (const recipientEmail of distinctRecipients)
        affectedEmails.add(recipientEmail);
    }
  }

  return [...affectedEmails];
}

export async function recordFirstPartyOpen(
  sendId: string,
  rawTrackingKey: string,
  meta: RequestMeta,
) {
  const trackingKey = rawTrackingKey.replace(/\.gif$/i, "");
  if (!sendId || !trackingKey) return null;

  const recipient = await db.campaignRecipient.findUnique({
    where: { sendId_trackingKey: { sendId, trackingKey } },
    select: {
      email: true,
      deliveredAt: true,
      openedAt: true,
      openSource: true,
      proxyOpenedAt: true,
      send: { select: { finishedAt: true, createdAt: true } },
    },
  });
  if (!recipient) return null;

  const occurredAt = meta.occurredAt ?? new Date();
  const appleRelayCidrs = await getAppleRelayCidrs();
  const verdict = classifyOpenRequest({
    method: meta.method,
    userAgent: meta.userAgent,
    ip: meta.ip,
    headers: meta.headers,
    sentAt: recipient.send.finishedAt ?? recipient.send.createdAt,
    deliveredAt: recipient.deliveredAt,
    occurredAt,
    appleRelayCidrs,
  });

  await db.campaignTrackingEvent.create({
    data: {
      sendId,
      email: recipient.email,
      kind: "open",
      source: "first_party",
      classification: verdict.classification,
      reason: verdict.reason,
      userAgent: meta.userAgent.slice(0, 500) || null,
      ipHash: hashTrackingIp(normalizeIp(meta.ip)),
      ipPrefix: verdict.ipPrefix,
      occurredAt,
    },
  });

  if (verdict.classification === "human") {
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId, email: recipient.email } },
      data: {
        ...(recipient.openSource !== "pixel"
          ? {
              openedAt:
                recipient.openedAt && recipient.openedAt < occurredAt
                  ? recipient.openedAt
                  : occurredAt,
              openSource: "pixel",
            }
          : {}),
        openCount: { increment: 1 },
        lastEventAt: occurredAt,
      },
    });
  } else {
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId, email: recipient.email } },
      data: {
        ...(recipient.proxyOpenedAt ? {} : { proxyOpenedAt: occurredAt }),
        proxyOpenCount: { increment: 1 },
        lastEventAt: occurredAt,
      },
    });
  }

  return verdict;
}

export async function resolveAndRecordFirstPartyClick(
  sendId: string,
  linkId: string,
  trackingKey: string,
  meta: RequestMeta,
): Promise<{
  redirectUrl: string;
  classification?: TrackingClassification;
} | null> {
  if (!sendId || !linkId || !trackingKey) return null;

  const [link, recipient] = await Promise.all([
    db.campaignLink.findFirst({
      where: { id: linkId, sendId },
      select: { id: true, url: true, dynamicField: true },
    }),
    db.campaignRecipient.findUnique({
      where: { sendId_trackingKey: { sendId, trackingKey } },
      select: {
        email: true,
        data: true,
        deliveredAt: true,
        send: { select: { finishedAt: true, createdAt: true } },
      },
    }),
  ]);
  if (!link) return null;

  let destination: string | null = null;
  if (link.dynamicField) {
    const data =
      recipient?.data && typeof recipient.data === "object"
        ? (recipient.data as Record<string, unknown>)
        : {};
    destination = safeRedirectUrl(String(data[link.dynamicField] ?? ""));
  } else {
    destination = safeRedirectUrl(link.url);
  }
  if (!destination) return null;

  if (!recipient) {
    return { redirectUrl: destination };
  }

  const occurredAt = meta.occurredAt ?? new Date();
  const normalizedIp = normalizeIp(meta.ip);
  const ipHash = hashTrackingIp(normalizedIp);
  const verdict = classifyClickRequest({
    method: meta.method,
    userAgent: meta.userAgent,
    ip: normalizedIp,
    headers: meta.headers,
    sentAt: recipient.send.finishedAt ?? recipient.send.createdAt,
    deliveredAt: recipient.deliveredAt,
    occurredAt,
  });

  try {
    await db.campaignTrackingEvent.create({
      data: {
        sendId,
        email: recipient.email,
        linkId: link.id,
        kind: "click",
        source: "first_party",
        classification: verdict.classification,
        reason: verdict.reason,
        userAgent: meta.userAgent.slice(0, 500) || null,
        ipHash,
        ipPrefix: verdict.ipPrefix,
        occurredAt,
      },
    });

    const affected =
      verdict.classification === "human"
        ? await detectAndReclassifyClickBursts(
            sendId,
            recipient.email,
            ipHash,
            occurredAt,
          )
        : [recipient.email];

    await Promise.all(
      affected.map((email) => recomputeRecipientEngagement(sendId, email)),
    );
  } catch {
    // Tracking storage failures must never block redirecting the user to their link.
  }

  return { redirectUrl: destination, classification: verdict.classification };
}
