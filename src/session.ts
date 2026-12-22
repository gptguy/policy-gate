import type { ChatMessage } from "./draft";
import type { Review } from "./gate";
import type { PlatformState } from "./platform";
import type { ShareStatus } from "./rollout";
import type { Rule } from "./rule";

export type ChangeStatus =
  | "reviewed"
  | "rolling_out"
  | "removing"
  | "live"
  | "rolled_back"
  | "needs_attention"
  | "expired";

export type Change = {
  id: string;
  rule: Rule;
  reading: string;
  expression: string;
  review: Review;
  overrides: Record<string, string>;
  status: ChangeStatus;
  /** Why the change ended the way it did. */
  reason: string | null;
  shares: Record<string, ShareStatus>;
  workflowId: string | null;
};

export type LogEntry = { key: string; at: string; message: string; details?: unknown };

/** Everything one browser session sees. The server writes it and the page only reads it. */
export type Session = {
  messages: ChatMessage[];
  thinking: boolean;
  platform: PlatformState;
  change: Change | null;
  log: LogEntry[];
};

/** While one of these is true, new changes are refused. */
export function isBusy(change: Change | null): boolean {
  return change?.status === "rolling_out" || change?.status === "removing" || change?.status === "needs_attention";
}
