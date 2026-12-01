import * as chrono from "chrono-node";

export type TimingState = "within_period" | "before_period" | "unknown";

export type Timing = { state: TimingState; note: string };

export function assessTiming(saidAt: string, effectiveDate: string | null, now: Date): Timing {
  const recorded = new Date(saidAt);
  const effective = effectiveDate ? chrono.parseDate(effectiveDate, now, { forwardDate: false }) : null;
  if (!effective || Number.isNaN(effective.getTime())) {
    return {
      state: "unknown",
      note: "No effective date was established. Do not say it changed since the earlier answer. Say it differs from what was recorded and that the date of the change could not be established.",
    };
  }
  if (effective.toISOString().slice(0, 10) > now.toISOString().slice(0, 10)) {
    return {
      state: "unknown",
      note: "The effective date is in the future, so this is a scheduled change and not a change that has already happened.",
    };
  }
  if (effective.getTime() >= recorded.getTime()) {
    return { state: "within_period", note: "The change took effect after the earlier answer was recorded." };
  }
  return {
    state: "before_period",
    note: "The change took effect before the earlier answer was recorded, so that answer was already outdated. This is not a change since then.",
  };
}
