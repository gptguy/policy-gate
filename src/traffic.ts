import { matches, type RequestShape, type Rule } from "./rule";

/** Identical requests, counted. `served` means the request succeeded before the rule existed. */
export type Traffic = RequestShape & { count: number; served: boolean };

export type PathImpact = { host: string; path: string; affected: number; working: number };

/** Working requests per host and path, and how many of them the rule would affect. */
export function measureImpact(rule: Rule, traffic: Traffic[]): PathImpact[] {
  const byPath = new Map<string, PathImpact>();
  for (const group of traffic) {
    if (!group.served) continue;
    const key = `${group.host}${group.path}`;
    const impact = byPath.get(key) ?? { host: group.host, path: group.path, affected: 0, working: 0 };
    impact.working += group.count;
    if (matches(rule, group)) impact.affected += group.count;
    byPath.set(key, impact);
  }
  return [...byPath.values()];
}

/** True above 1%. Exactly 1% is allowed. Integer maths, so the boundary is exact. */
export function overLimit({ affected, working }: PathImpact): boolean {
  return affected * 100 > working;
}

/** Paths where live impact is more than 1 percentage point above what the review measured. */
export function worseThanReviewed(live: PathImpact[], reviewed: PathImpact[]): PathImpact[] {
  return live.filter((now) => {
    const before = reviewed.find((impact) => impact.host === now.host && impact.path === now.path);
    if (!before) return overLimit(now);
    return 100 * (now.affected * before.working - before.affected * now.working) > now.working * before.working;
  });
}

export function describeImpact({ host, path, affected, working }: PathImpact): string {
  const percent = (affected / working) * 100;
  const shown = percent > 0 && percent < 0.1 ? "under 0.1" : String(Number(percent.toFixed(1)));
  return `${affected.toLocaleString("en")} of ${working.toLocaleString("en")} working requests to ${host}${path} (${shown}%)`;
}
