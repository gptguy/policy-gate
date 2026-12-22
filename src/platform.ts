import type { Rule } from "./rule";
import { afterSharing, recent } from "./seed";
import type { Traffic } from "./traffic";

export type LocalRule = { id: string; description: string };
export type Share = { id: string; rule: Rule };

export type Account = {
  id: string;
  name: string;
  hosts: string[];
  /** Has the Enterprise WAF entitlement that receiving a share needs. */
  entitled: boolean;
  /** The account's own account-level WAF custom rules. */
  localRules: LocalRule[];
  shares: Share[];
};

export type PlatformState = { accounts: Account[]; removalsFail: boolean };

/**
 * Stands in for Cloudflare Organizations. It applies the documented sharing
 * limits itself and never calls the gate, so a rollout can find that the
 * platform disagrees with the review.
 *
 * https://developers.cloudflare.com/fundamentals/organizations/policy-sharing/
 */
export class SimulatedPlatform {
  constructor(private state: PlatformState) {}

  account(accountId: string): Account {
    const account = this.state.accounts.find(({ id }) => id === accountId);
    if (!account) throw new Error(`Unknown account: ${accountId}`);
    return account;
  }

  /** Repeating a share is safe. A share can succeed here and still not apply. */
  share(accountId: string, share: Share): void {
    const account = this.account(accountId);
    if (!account.entitled) throw new Error(`${account.name} does not have the Enterprise WAF entitlement`);
    if (!account.shares.some(({ id }) => id === share.id)) account.shares.push(share);
  }

  /** An existing share is not applied while the account has its own account-level rules. */
  isApplied(accountId: string, shareId: string): boolean {
    const account = this.account(accountId);
    return account.localRules.length === 0 && account.shares.some(({ id }) => id === shareId);
  }

  /** Removing a share that is already gone is safe. */
  removeShare(accountId: string, shareId: string): void {
    const account = this.account(accountId);
    if (!account.shares.some(({ id }) => id === shareId)) return;
    if (this.state.removalsFail) throw new Error(`The platform refused to remove the share from ${account.name}`);
    account.shares = account.shares.filter(({ id }) => id !== shareId);
  }

  /** While a share is active, the account cannot deploy its own account-level rules. */
  addLocalRule(accountId: string, rule: LocalRule): void {
    const account = this.account(accountId);
    if (account.shares.length > 0) {
      throw new Error(`${account.name} has an active share, so Cloudflare does not let it add its own account-level rules`);
    }
    account.localRules.push(rule);
  }

  recentTraffic(accountId: string): Traffic[] {
    return recent[accountId] ?? [];
  }

  trafficAfterSharing(accountId: string): Traffic[] {
    return afterSharing[accountId] ?? this.recentTraffic(accountId);
  }
}
