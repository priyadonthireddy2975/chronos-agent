import * as chrono from "chrono-node";

export type TimingState = "within_period" | "before_period" | "unknown";

export type Timing = { state: TimingState; note: string };

const unknownNote =
  "No effective date was established. Do not say it changed since the earlier answer, and do not say nothing changed. Say it differs from what was recorded and that the date of the change could not be established.";

function iso(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function assessTiming(saidAt: string, effectiveDate: string | null, now: Date): Timing {
  const recordedDay = iso(new Date(saidAt).getTime());
  const nowDay = iso(now.getTime());
  const parsed = effectiveDate ? chrono.parse(effectiveDate, now, { forwardDate: false })[0] : undefined;
  if (!parsed) return { state: "unknown", note: unknownNote };

  const start = parsed.start;
  let low: string;
  let high: string;
  if (start.isCertain("day")) {
    const d = start.date();
    low = high = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  } else if (start.isCertain("month")) {
    const y = start.get("year") ?? now.getUTCFullYear();
    const m = start.get("month") ?? 1;
    low = iso(Date.UTC(y, m - 1, 1));
    high = iso(Date.UTC(y, m, 0));
  } else {
    const y = start.get("year") ?? now.getUTCFullYear();
    low = iso(Date.UTC(y, 0, 1));
    high = iso(Date.UTC(y, 11, 31));
  }

  if (low > nowDay) {
    return {
      state: "unknown",
      note: "The effective date is in the future, so this is a scheduled change and not a change that has already happened.",
    };
  }
  if (high < recordedDay) {
    return {
      state: "before_period",
      note: "The change took effect before the earlier answer was recorded, so that answer was already outdated when it was given. Do not describe this as a recent change, and do not claim that nothing has changed since then.",
    };
  }
  if (low === high ? low >= recordedDay : low > recordedDay) {
    return { state: "within_period", note: "The change took effect after the earlier answer was recorded." };
  }
  return {
    state: "unknown",
    note: "The source gives only a month or year that overlaps the date of the earlier answer, so it is unclear whether the change came before or after it. Say the value differs and the exact date is unclear.",
  };
}
