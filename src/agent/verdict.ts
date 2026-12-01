import { compareValues, supportsValue, type Outcome } from "./compare.js";
import { assessTiming, type TimingState } from "./timing.js";
import { validateClaimSource } from "../citations.js";
import { officialScore, type Source } from "../sources.js";
import { subjectTokens } from "../text.js";

export type Status = "CHANGED" | "UNCHANGED" | "DIFFERENCE_DETECTED" | "UNVERIFIED";

export type VerdictInput = {
  claim: { subject: string; attribute: string; value: string; said_at: string; evidence: string };
  currentValue: string | null;
  sourceId: number | null;
  effectiveDate: string | null;
  sources: Source[];
  now: Date;
  known?: Set<string>;
};

export function decideStatus(outcome: Outcome, timing: TimingState): Status {
  if (outcome === "insufficient" || outcome === "uncomparable") return "UNVERIFIED";
  if (outcome === "same") return "UNCHANGED";
  return timing === "within_period" ? "CHANGED" : "DIFFERENCE_DETECTED";
}

export function buildVerdict({ claim, currentValue, sourceId, effectiveDate, sources, now, known }: VerdictInput) {
  const tokens = subjectTokens(claim.subject);
  if (known) for (const t of tokens) known.add(t);
  const given = sourceId != null ? sources.find((s) => s.id === sourceId) : undefined;

  let chosen: Source | undefined;
  let evidenceNote: string | null = null;
  if (currentValue && currentValue.trim()) {
    const segment = `${claim.subject} ${currentValue}`;
    const valid = sources.filter(
      (s) => supportsValue(currentValue, s.snippet) && validateClaimSource(segment, s, { entities: tokens, now }).ok,
    );
    const ranked = [...valid].sort(
      (a, b) => officialScore(b.url, tokens) - officialScore(a.url, tokens) || Number(b === given) - Number(a === given),
    );
    chosen = ranked[0];
    if (!chosen) {
      evidenceNote = given
        ? "The cited source does not state this value for this subject, and no other search result does."
        : "No search result states this value for this subject.";
    } else if (given && chosen !== given) {
      evidenceNote = "A better source for this subject was used instead of the one cited.";
    }
  }

  const stillListed = chosen
    ? sources.filter(
        (s) =>
          s !== chosen &&
          supportsValue(claim.value, s.snippet) &&
          validateClaimSource(`${claim.subject} ${claim.value}`, s, { entities: tokens, now }).ok,
      )
    : [];

  const compared = compareValues(claim.value, currentValue, chosen?.snippet ?? null);
  const timing = assessTiming(claim.said_at, effectiveDate, now);
  let status = decideStatus(compared.outcome, timing.state);
  const conflict = compared.outcome === "different" && stillListed.length > 0;
  if (conflict && status === "CHANGED") status = "DIFFERENCE_DETECTED";

  let reason = evidenceNote && compared.outcome === "insufficient" ? evidenceNote : compared.reason;
  if (status === "DIFFERENCE_DETECTED") reason = `${compared.reason} ${timing.note}`;
  if (status === "CHANGED") reason = `${compared.reason} ${timing.note}`;
  if (conflict) {
    reason = `${compared.reason} Sources disagree: another source for this subject still lists the earlier value (${stillListed.map((s) => s.url).join(", ")}). They may describe different plans or tiers, so say that the sources conflict instead of choosing one silently.`;
  }

  return {
    status,
    reason,
    kind: compared.kind,
    timing: timing.state,
    source: chosen ?? null,
    source_official: chosen ? officialScore(chosen.url, tokens) >= 2 : false,
    evidence_note: evidenceNote,
    sources_disagree: conflict,
    old_value_origin: "earlier conversation",
    old_value_basis:
      claim.evidence === "supported"
        ? "matched its source when it was stated"
        : "stated in that conversation and not verified against a source",
    current_value_origin: chosen ? "web search" : "not verified",
  };
}
