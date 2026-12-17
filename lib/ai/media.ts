import { randomUUID } from "node:crypto";
import { AppError } from "../errors";
import { hasSupabaseAdmin, supabase, supabaseAdmin } from "../supabase";

export const EMAIL_ASSET_BUCKET = "email-template-assets";
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export function detectImageContentType(bytes: Buffer): string {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 3 &&
    bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  throw new AppError("Generated image returned unsupported image bytes.", 502);
}

export function isWorkspaceAssetUrl(rawUrl: string): boolean {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!base) return false;
  try {
    const parsed = new URL(rawUrl);
    const expected = new URL(base);
    return (
      parsed.origin === expected.origin &&
      (parsed.pathname.startsWith(
        `/storage/v1/object/public/${EMAIL_ASSET_BUCKET}/`,
      ) ||
        parsed.pathname.startsWith(
          `/storage/v1/object/public/email-archive-images/`,
        ))
    );
  } catch {
    return false;
  }
}

async function storageBucket() {
  if (hasSupabaseAdmin()) {
    return supabaseAdmin().storage.from(EMAIL_ASSET_BUCKET);
  }
  return (await supabase()).storage.from(EMAIL_ASSET_BUCKET);
}

export async function uploadAiGeneratedImage(
  bytes: Buffer,
  slugHint = "banner",
): Promise<{
  url: string;
  filename: string;
  contentType: string;
  size: number;
}> {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
    throw new AppError("Generated image size is invalid (max 10 MB).", 502);
  }
  const contentType = detectImageContentType(bytes);
  const ext = EXT_BY_MIME[contentType];
  if (!ext) {
    throw new AppError("Generated image format is not supported.", 502);
  }
  const cleanSlug = slugHint
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  const filename = `ai-${cleanSlug || "banner"}-${randomUUID().slice(0, 8)}.${ext}`;

  const bucket = await storageBucket();
  const { error } = await bucket.upload(filename, bytes, {
    contentType,
    cacheControl: "31536000",
    upsert: false,
  });
  if (error) {
    throw new AppError(
      `Could not store generated banner in Supabase Storage: ${error.message}`,
      502,
    );
  }
  const { data } = bucket.getPublicUrl(filename);
  return {
    url: data.publicUrl,
    filename,
    contentType,
    size: bytes.length,
  };
}

export async function listWorkspaceMediaAssets(
  search = "",
  limit = 20,
): Promise<{ filename: string; url: string; createdAt?: string }[]> {
  try {
    const bucket = await storageBucket();
    const { data, error } = await bucket.list("", {
      limit: Math.min(Math.max(limit, 1), 50),
      search: search.trim() || undefined,
      sortBy: { column: "created_at", order: "desc" },
    });
    if (error || !data) return [];
    return data
      .filter((item) => Boolean(item.name) && !item.name.endsWith("/"))
      .map((item) => ({
        filename: item.name,
        url: bucket.getPublicUrl(item.name).data.publicUrl,
        createdAt: item.created_at ?? undefined,
      }));
  } catch {
    return [];
  }
}

export async function fetchWorkspaceReferenceImage(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!isWorkspaceAssetUrl(rawUrl)) return null;
  const response = await fetchImpl(rawUrl, {
    signal: AbortSignal.timeout(20000),
    cache: "no-store",
  });
  if (!response.ok) return null;
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
  try {
    const contentType = detectImageContentType(bytes);
    return { bytes, contentType };
  } catch {
    return null;
  }
}
