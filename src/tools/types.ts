export type SearchParams = {
  query: string;
  topic?: "general" | "news" | "finance";
  timeRange?: "day" | "week" | "month" | "year";
  domains?: string[];
  since?: string;
  fresh?: boolean;
};

export type SearchHit = {
  title: string;
  url: string;
  content: string;
  publishedDate: string | null;
};

export type SearchOutcome = {
  hits: SearchHit[];
  retrievedAt: string;
  cached: boolean;
  quarantined?: number;
};

export type SearchErrorCode = "budget" | "deadline" | "unavailable" | "invalid" | "auth" | "quota" | "rate_limited";

export class SearchError extends Error {
  constructor(
    readonly code: SearchErrorCode,
    message: string,
  ) {
    super(message);
  }
}
