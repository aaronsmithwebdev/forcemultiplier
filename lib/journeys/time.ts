import { defaultTimeZone } from "../time-zone";
import type { JourneySendWindow } from "./schema";

const UNIT_MS = {
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 7 * 86_400_000,
} as const;

export function addDuration(
  from: Date,
  amount: number,
  unit: keyof typeof UNIT_MS,
): Date {
  return new Date(from.getTime() + amount * UNIT_MS[unit]);
}

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sun ... 6 = Sat
};

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getLocalParts(date: Date, timeZone: string): LocalParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    weekday: WEEKDAY_MAP[map.weekday] ?? 0,
  };
}

/**
 * Converts a local calendar date + time in `timeZone` to the earliest matching UTC Date.
 * Safely handles DST spring-forward gaps by advancing to the first valid instant after the gap.
 */
export function localDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const approxUtc = Date.UTC(year, month - 1, day, hour, minute);
  const candidates: number[] = [];
  for (const offsetSample of [
    approxUtc - 86_400_000,
    approxUtc,
    approxUtc + 86_400_000,
  ]) {
    const local = getLocalParts(new Date(offsetSample), timeZone);
    const localAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
    );
    const tzOffsetMs = localAsUtc - offsetSample;
    const candidate = approxUtc - tzOffsetMs;
    const check = getLocalParts(new Date(candidate), timeZone);
    if (
      check.year === year &&
      check.month === month &&
      check.day === day &&
      check.hour === hour &&
      check.minute === minute
    ) {
      candidates.push(candidate);
    }
  }
  if (candidates.length) {
    return new Date(Math.min(...candidates));
  }
  // DST spring-forward gap: use the post-transition offset (approxUtc + 2h).
  const after = approxUtc + 2 * 3_600_000;
  const localAfter = getLocalParts(new Date(after), timeZone);
  const tzOffsetAfter =
    Date.UTC(
      localAfter.year,
      localAfter.month - 1,
      localAfter.day,
      localAfter.hour,
      localAfter.minute,
    ) - after;
  return new Date(approxUtc - tzOffsetAfter);
}

/**
 * Returns the earliest Date >= `candidate` that falls within the configured send window.
 * If the window is disabled or null, returns `candidate` unchanged.
 */
export function nextAllowedSendTime(
  candidate: Date,
  window: JourneySendWindow | null | undefined,
): Date {
  if (!window || !window.enabled || !window.daysOfWeek.length) {
    return candidate;
  }
  const tz = window.timeZone || defaultTimeZone;
  const allowedDays = new Set(window.daysOfWeek);
  const startHour = Math.max(0, Math.min(23, window.startHour));
  const endHour = Math.max(startHour + 1, Math.min(24, window.endHour));

  const local = getLocalParts(candidate, tz);
  if (
    allowedDays.has(local.weekday) &&
    local.hour >= startHour &&
    local.hour < endHour
  ) {
    return candidate;
  }

  // Search up to 8 calendar days forward from the candidate's local date.
  const baseDateUtc = Date.UTC(local.year, local.month - 1, local.day);
  for (let dayOffset = 0; dayOffset <= 8; dayOffset++) {
    const targetDay = new Date(baseDateUtc + dayOffset * 86_400_000);
    const y = targetDay.getUTCFullYear();
    const m = targetDay.getUTCMonth() + 1;
    const d = targetDay.getUTCDate();
    const slot = localDateTimeToUtc(y, m, d, startHour, 0, tz);
    if (slot.getTime() < candidate.getTime()) continue;
    const slotParts = getLocalParts(slot, tz);
    if (allowedDays.has(slotParts.weekday)) {
      return slot;
    }
  }
  return candidate;
}

export function resolveWaitUntilDate(
  step: {
    mode: "fixed" | "event_relative";
    fixedDate?: string;
    relativeDays?: number;
    localTime: string;
    timeZone?: string;
  },
  context: Record<string, unknown>,
  fallbackTimeZone = defaultTimeZone,
  now = new Date(),
): Date {
  const tz = step.timeZone || fallbackTimeZone || defaultTimeZone;
  const [hourStr, minStr] = (step.localTime || "09:00").split(":");
  const hour = Number(hourStr) || 9;
  const minute = Number(minStr) || 0;

  let baseDateStr: string | null = null;
  if (step.mode === "fixed") {
    baseDateStr = step.fixedDate || null;
  } else {
    const rawEventDate =
      typeof context.eventDate === "string"
        ? context.eventDate
        : typeof context.FunraisinEventDate === "string"
          ? context.FunraisinEventDate
          : null;
    if (rawEventDate && /^\d{4}-\d{2}-\d{2}/.test(rawEventDate)) {
      baseDateStr = rawEventDate.slice(0, 10);
    }
  }

  if (!baseDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(baseDateStr)) {
    // Missing event date: continue immediately rather than stalling forever.
    return now;
  }

  const [y, m, d] = baseDateStr.split("-").map(Number);
  const shifted = new Date(
    Date.UTC(y, m - 1, d) +
      (step.mode === "event_relative" ? (step.relativeDays ?? 0) : 0) *
        86_400_000,
  );
  const target = localDateTimeToUtc(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
    hour,
    minute,
    tz,
  );
  return target.getTime() < now.getTime() ? now : target;
}
