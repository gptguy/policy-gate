import type { PlatformState } from "./platform";
import type { Rule } from "./rule";
import type { Traffic } from "./traffic";

/** A fictional retailer. Every host uses the reserved .example domain. */
export function seedPlatform(): PlatformState {
  const account = (id: string, name: string, host: string) => ({
    id,
    name,
    hosts: [host],
    entitled: true,
    localRules: [],
    shares: [],
  });
  return {
    removalsFail: false,
    accounts: [
      account("store", "Online store", "shop.example"),
      account("support", "Customer support", "help.example"),
      account("wholesale", "Wholesale", "trade.example"),
      account("careers", "Careers", "jobs.example"),
      {
        ...account("payments", "Payments", "pay.example"),
        localRules: [{ id: "seeded", description: "Block old payment API versions" }],
      },
      { ...account("outlet", "Outlet (acquired)", "outlet.example"), entitled: false },
    ],
  };
}

function on(host: string, rows: [method: string, path: string, country: string, count: number, served?: boolean][]): Traffic[] {
  return rows.map(([method, path, country, count, served = true]) => ({ host, method, path, country, count, served }));
}

const wholesale = on("trade.example", [
  ["GET", "/", "US", 5200],
  ["GET", "/", "CA", 900],
  ["POST", "/login", "US", 640],
  ["POST", "/login", "CA", 110],
  ["POST", "/api/orders", "US", 780],
  ["POST", "/api/orders", "CA", 120],
  ["GET", "/wp-admin/setup.php", "NL", 210, false],
]);

export const recent: Record<string, Traffic[]> = {
  store: on("shop.example", [
    ["GET", "/", "US", 41000],
    ["GET", "/", "CA", 5200],
    ["GET", "/", "GB", 900],
    ["POST", "/login", "US", 3900],
    ["POST", "/login", "CA", 480],
    ["POST", "/login", "RU", 730, false],
    ["POST", "/checkout", "US", 2100],
    ["POST", "/checkout", "CA", 260],
    // The payment provider calls from Ireland: 38 requests out of more than 53,000.
    ["POST", "/webhooks/payments", "IE", 38],
    ["GET", "/wp-admin/setup.php", "NL", 1900, false],
  ]),
  support: on("help.example", [
    ["GET", "/", "US", 8800],
    ["GET", "/", "CA", 1300],
    ["POST", "/login", "US", 1720],
    ["POST", "/login", "CA", 100],
    // The outsourced support team signs in from the Philippines.
    ["POST", "/login", "PH", 180],
    ["GET", "/wp-admin/setup.php", "NL", 640, false],
  ]),
  wholesale,
  careers: on("jobs.example", [
    ["GET", "/", "US", 1400],
    ["GET", "/", "CA", 210],
    ["POST", "/login", "US", 90],
    ["POST", "/apply", "US", 160],
    ["POST", "/apply", "CA", 24],
    ["GET", "/wp-admin/setup.php", "NL", 120, false],
  ]),
  payments: on("pay.example", [
    ["POST", "/v2/charge", "US", 6400],
    ["POST", "/v2/charge", "CA", 720],
    ["POST", "/login", "US", 210],
  ]),
  outlet: on("outlet.example", [
    ["GET", "/", "US", 2600],
    ["POST", "/login", "US", 130],
    ["GET", "/wp-admin/setup.php", "NL", 300, false],
  ]),
};

/** Accounts not listed here keep the same traffic after a rule is shared. */
export const afterSharing: Record<string, Traffic[]> = {
  // A new German partner starts ordering after the review, so the replay could not have seen it.
  wholesale: [...wholesale, ...on("trade.example", [["POST", "/api/orders", "DE", 60]])],
};

const outsideHome: Rule["country"] = { op: "not_in", codes: ["US", "CA"] };

/** Rules that work without the model. */
export const examples: { id: string; title: string; rule: Rule }[] = [
  {
    id: "wp-admin",
    title: "Block WordPress admin probes",
    rule: { action: "block", host: null, path: { op: "starts_with", value: "/wp-admin" }, method: null, country: null },
  },
  {
    id: "posts",
    title: "Block every POST from outside the US and Canada",
    rule: { action: "block", host: null, path: null, method: "POST", country: outsideHome },
  },
  {
    id: "orders",
    title: "Block foreign calls to the orders API",
    rule: { action: "block", host: null, path: { op: "is", value: "/api/orders" }, method: "POST", country: outsideHome },
  },
];
