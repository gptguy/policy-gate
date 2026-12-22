import { z } from "zod";

const COUNTRIES = new Set(
  (
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
    "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
    "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
    "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ " +
    "NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
    "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
    "UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
  ).split(" "),
);

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

// The host and path character sets also keep quotes and backslashes out of the
// expression that toExpression builds.
export const ruleSchema = z
  .strictObject({
    action: z.enum(["block", "managed_challenge"]),
    host: z
      .string()
      .regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/, "must be a plain lowercase hostname")
      .max(253)
      .nullable(),
    path: z
      .strictObject({
        op: z.enum(["is", "starts_with"]),
        value: z
          .string()
          .regex(/^\/[A-Za-z0-9._~%/-]*$/, "must start with / and contain no query string or wildcard")
          .max(200),
      })
      .nullable(),
    method: z.enum(METHODS).nullable(),
    country: z
      .strictObject({
        op: z.enum(["in", "not_in"]),
        codes: z
          .array(
            z.string().refine((code) => COUNTRIES.has(code), {
              error: (issue) => `${String(issue.input)} is not an ISO 3166-1 two-letter country code`,
            }),
          )
          .min(1)
          .max(50),
      })
      .nullable(),
  })
  .refine((rule) => rule.host || rule.path || rule.method || rule.country, "needs at least one condition");

export type Rule = z.infer<typeof ruleSchema>;

export type RequestShape = { host: string; path: string; method: string; country: string };

export function matches(rule: Rule, request: RequestShape): boolean {
  if (rule.host && request.host !== rule.host) return false;
  if (rule.method && request.method !== rule.method) return false;
  if (rule.path) {
    const { op, value } = rule.path;
    if (op === "is" ? request.path !== value : !request.path.startsWith(value)) return false;
  }
  if (rule.country) {
    const listed = rule.country.codes.includes(request.country);
    if (listed !== (rule.country.op === "in")) return false;
  }
  return true;
}

export function toExpression(rule: Rule): string {
  const parts: string[] = [];
  if (rule.host) parts.push(`http.host eq "${rule.host}"`);
  if (rule.path) {
    parts.push(
      rule.path.op === "is"
        ? `http.request.uri.path eq "${rule.path.value}"`
        : `starts_with(http.request.uri.path, "${rule.path.value}")`,
    );
  }
  if (rule.method) parts.push(`http.request.method eq "${rule.method}"`);
  if (rule.country) {
    const set = `ip.src.country in {${rule.country.codes.map((code) => `"${code}"`).join(" ")}}`;
    parts.push(rule.country.op === "in" ? set : `not ${set}`);
  }
  return parts.map((part) => `(${part})`).join(" and ");
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

export function toReading(rule: Rule): string {
  const verb = rule.action === "block" ? "Block" : "Challenge";
  const method = rule.method ? `${rule.method} requests` : "all requests";
  const path = !rule.path
    ? "to any path"
    : rule.path.op === "is"
      ? `to exactly ${rule.path.value}`
      : `to paths starting with ${rule.path.value}`;
  const host = rule.host ? `on ${rule.host}` : "on every host";
  const names = rule.country?.codes.map((code) => `${regionNames.of(code)} (${code})`) ?? [];
  const list = new Intl.ListFormat("en", { type: rule.country?.op === "in" ? "disjunction" : "conjunction" }).format(names);
  const country = !rule.country
    ? "from any country"
    : rule.country.op === "in"
      ? `from ${list}`
      : `from every country except ${list}`;
  return `${verb} ${method} ${path} ${host}, ${country}.`;
}
