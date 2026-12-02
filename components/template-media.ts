import { createBrowserClient } from "@supabase/ssr";
import type { MediaAsset, MediaProvider } from "@templatical/types";
const assetBucket = "email-template-assets";
const assetTypes: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export function templateMediaProvider(): MediaProvider {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Supabase Storage is not configured.");
  const storage = createBrowserClient(url, key).storage.from(assetBucket);
  const asset = (file: {
    id?: string | null;
    name: string;
    created_at?: string | null;
    updated_at?: string | null;
    metadata?: Record<string, unknown> | null;
  }): MediaAsset => ({
    id: file.id || file.name,
    url: storage.getPublicUrl(file.name).data.publicUrl,
    filename: file.name,
    mimeType:
      typeof file.metadata?.mimetype === "string"
        ? file.metadata.mimetype
        : undefined,
    size:
      typeof file.metadata?.size === "number" ? file.metadata.size : undefined,
    createdAt: file.created_at || undefined,
    updatedAt: file.updated_at || undefined,
    canUpdate: false,
    canDelete: false,
  });
  return {
    async list({ search } = {}) {
      const { data, error } = await storage.list("", {
        limit: 100,
        search,
        sortBy: { column: "created_at", order: "desc" },
      });
      if (error) throw new Error(error.message);
      return { items: data.map(asset) };
    },
    async create({ file }) {
      if (file.size > 10 * 1024 * 1024)
        throw new Error("Choose an image smaller than 10 MB.");
      const extension = assetTypes[file.type];
      if (!extension)
        throw new Error("Choose a PNG, JPEG, GIF, or WebP image.");
      const name = `${crypto.randomUUID()}.${extension}`;
      const { data, error } = await storage.upload(name, file, {
        cacheControl: "31536000",
        contentType: file.type,
      });
      if (error) throw new Error(error.message);
      return asset({
        id: data.id,
        name: data.path,
        created_at: new Date().toISOString(),
        metadata: { mimetype: file.type, size: file.size },
      });
    },
    update: false,
    delete: false,
    folders: false,
    replace: false,
    importFromUrl: false,
    checkUsage: false,
    frequentlyUsed: false,
    storage: false,
    maxFileSize: 10 * 1024 * 1024,
    mimeTypes: { images: Object.keys(assetTypes) },
  };
}
