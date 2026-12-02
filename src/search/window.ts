export type Window = { from: string | null; to: string };

const rangeDays = { day: 1, week: 7, month: 30, year: 365 } as const;

function day(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function resolveWindow(params: { timeRange?: keyof typeof rangeDays; since?: string }, now: Date): Window {
  const to = day(now);
  if (params.since && /^\d{4}-\d{2}-\d{2}$/.test(params.since)) return { from: params.since, to };
  if (params.timeRange) return { from: day(new Date(now.getTime() - rangeDays[params.timeRange] * 86_400_000)), to };
  return { from: null, to };
}

export function windowDays(window: Window) {
  if (!window.from) return null;
  return Math.max(0, Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000));
}
