import type { Prisma } from "@prisma/client";

export const AUTO_REVISION_WINDOW_MS = 5 * 60 * 1000;

export type RevisionMetadata = {
  id: string;
  automatic: boolean;
  label: string | null;
  createdBy: string;
  createdAt: Date;
};

export function shouldCoalesceAutomaticRevision(
  latest: RevisionMetadata | null,
  userId: string,
  nowMs: number,
  windowMs = AUTO_REVISION_WINDOW_MS,
): boolean {
  if (!latest) return false;
  if (!latest.automatic || latest.label) return false;
  if (latest.createdBy !== userId) return false;
  const ageMs = nowMs - latest.createdAt.getTime();
  return ageMs >= 0 && ageMs < windowMs;
}

type RevisionStore = {
  findLatest: () => Promise<RevisionMetadata | null>;
  create: (data: {
    content: Prisma.InputJsonValue;
    createdBy: string;
    automatic: boolean;
    label?: string;
    createdAt?: Date;
  }) => Promise<unknown>;
  updateContent: (
    id: string,
    content: Prisma.InputJsonValue,
  ) => Promise<unknown>;
};

export async function recordContentRevision(
  store: RevisionStore,
  input: {
    previousContent?: Prisma.InputJsonValue;
    previousAuthorId?: string;
    content: Prisma.InputJsonValue;
    userId: string;
    automatic?: boolean;
    label?: string;
    now?: Date;
    windowMs?: number;
  },
) {
  const automatic = input.automatic ?? true;
  const now = input.now ?? new Date();
  const latest = await store.findLatest();

  if (!latest && input.previousContent !== undefined) {
    await store.create({
      content: input.previousContent,
      createdBy: input.previousAuthorId || input.userId,
      automatic: false,
      label: "Before edit",
      createdAt: new Date(now.getTime() - 1000),
    });
  }

  if (
    automatic &&
    !input.label &&
    shouldCoalesceAutomaticRevision(
      latest,
      input.userId,
      now.getTime(),
      input.windowMs,
    )
  ) {
    await store.updateContent(latest!.id, input.content);
    return;
  }

  await store.create({
    content: input.content,
    createdBy: input.userId,
    automatic,
    ...(input.label ? { label: input.label } : {}),
    createdAt: now,
  });
}
