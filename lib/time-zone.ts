export const timeZones = [
  "Australia/Sydney",
  "Australia/Melbourne",
  "Australia/Brisbane",
  "Australia/Adelaide",
  "Australia/Perth",
  "Australia/Hobart",
  "Australia/Darwin",
  "UTC",
] as const;

export const defaultTimeZone = "Australia/Sydney";

export function scheduledLocalTime(
  value: string,
  timeZone: string,
  now = new Date(),
) {
  if (
    !/^20\d\d-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/.test(
      value,
    )
  )
    throw new Error("Choose a valid send date and time.");
  const [year, month, day, hour, minute] = value.split(/[-T:]/).map(Number);
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  if (new Date(wanted).toISOString().slice(0, 16) !== value)
    throw new Error("Choose a valid send date and time.");
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = (date: Date) =>
    Object.fromEntries(
      formatter
        .formatToParts(date)
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, Number(part.value)]),
    );
  const matches = new Set<number>();
  for (const sample of [wanted - 86_400_000, wanted, wanted + 86_400_000]) {
    const local = parts(new Date(sample));
    const offset =
      Date.UTC(
        local.year,
        local.month - 1,
        local.day,
        local.hour,
        local.minute,
      ) - sample;
    const candidate = wanted - offset;
    const actual = parts(new Date(candidate));
    if (
      actual.year === year &&
      actual.month === month &&
      actual.day === day &&
      actual.hour === hour &&
      actual.minute === minute
    )
      matches.add(candidate);
  }
  if (matches.size !== 1)
    throw new Error(
      "This local time is missing or repeated because of daylight saving. Choose another time.",
    );
  const result = new Date([...matches][0]);
  if (result <= now) throw new Error("Choose a send time in the future.");
  return result;
}

export function formatDate(
  value: string | Date | null | undefined,
  timeZone: string,
) {
  return value
    ? new Date(value).toLocaleString("en-AU", {
        timeZone,
        timeZoneName: "short",
      })
    : "Not yet";
}
