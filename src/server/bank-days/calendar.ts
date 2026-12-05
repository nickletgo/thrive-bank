type ZonedDate = {
  year: number;
  month: number;
  day: number;
  weekday: number;
};

export function currentBankDayBoundary(
  now: Date,
  timeZone: string,
  bankDay: number,
) {
  const current = zonedDate(now, timeZone);
  const date = new Date(Date.UTC(current.year, current.month - 1, current.day));
  const daysSince = (current.weekday - bankDay + 7) % 7;
  date.setUTCDate(date.getUTCDate() - daysSince);

  return {
    boundary: localMidnightToUtc(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
      },
      timeZone,
    ),
    isToday: daysSince === 0,
  };
}

export function bankDayStatusFor(
  createdAt: Date,
  lastScheduledFor: Date | undefined,
  now: Date,
  timeZone: string,
  bankDay: number,
) {
  const { boundary, isToday } = currentBankDayBoundary(now, timeZone, bankDay);
  const due =
    (boundary.getTime() >= createdAt.getTime() || isToday) &&
    (!lastScheduledFor ||
      lastScheduledFor.getTime() < boundary.getTime());
  return due ? (isToday ? "DUE" : "OVERDUE") : "NOT_DUE";
}

function zonedDate(date: Date, timeZone: string): ZonedDate {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      values.weekday!,
    ),
  };
}

function localMidnightToUtc(
  localDate: { year: number; month: number; day: number },
  timeZone: string,
) {
  const target = Date.UTC(localDate.year, localDate.month - 1, localDate.day);
  let instant = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = zonedDateTime(new Date(instant), timeZone);
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    instant += target - represented;
  }
  return new Date(instant);
}

function zonedDateTime(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hourCycle: "h23",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}
