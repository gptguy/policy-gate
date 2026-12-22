import { useAgent } from "agents/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PolicyAgent } from "../agent";
import { openFailures } from "../gate";
import type { Account } from "../platform";
import { examples } from "../seed";
import { isBusy, type Change, type LogEntry, type Session } from "../session";

const SESSION_KEY = "policy-gate-session";

function sessionId(): string {
  const id = localStorage.getItem(SESSION_KEY) ?? crypto.randomUUID();
  localStorage.setItem(SESSION_KEY, id);
  return id;
}

function reset() {
  localStorage.setItem(SESSION_KEY, crypto.randomUUID());
  location.reload();
}

type Call = (method: string, ...args: unknown[]) => Promise<void>;

export function App() {
  const [name] = useState(sessionId);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agent = useAgent<PolicyAgent, Session>({ agent: "PolicyAgent", name, onStateUpdate: setSession });

  const call: Call = async (method, ...args) => {
    setError(null);
    try {
      await agent.call(method as never, args as never);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (!session) return <p className="loading">Connecting…</p>;
  const { change, platform, log } = session;

  return (
    <>
      <header>
        <h1>Policy Gate</h1>
        <p>Review a firewall rule against every account before it is shared. The accounts and traffic are simulated.</p>
        <button onClick={reset}>Reset demo</button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <main>
        <Chat session={session} call={call} />
        <div className="stack">
          {change ? <Review key={change.id} change={change} call={call} /> : <Empty />}
          <Accounts accounts={platform.accounts} removalsFail={platform.removalsFail} change={change} call={call} />
          <Log entries={log} />
        </div>
      </main>
    </>
  );
}

function Empty() {
  return (
    <section>
      <h2>Rule</h2>
      <p className="quiet">Describe a rule in the chat, or pick an example.</p>
    </section>
  );
}

function Chat({ session, call }: { session: Session; call: Call }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const { messages, thinking, change } = session;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length, thinking]);

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || thinking) return;
    void call("chat", text);
    setText("");
  };

  return (
    <section className="chat">
      <h2>Chat</h2>
      <p className="quiet">The model drafts rules. Messages marked Gate are written by code, not the model.</p>
      <div className="messages" aria-live="polite">
        {messages.map((message, index) => (
          <p key={index} className={`message ${message.role}`}>
            <span className="who">{{ user: "You", assistant: "Model", gate: "Gate" }[message.role]}</span>
            {message.text}
          </p>
        ))}
        {thinking && <p className="quiet">Drafting…</p>}
        <div ref={end} />
      </div>
      <form onSubmit={send}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={500}
          placeholder="Block logins from outside the US and Canada"
          aria-label="Describe a rule"
        />
        <button className="primary" disabled={thinking || !text.trim()}>
          Send
        </button>
      </form>
      <h3>Examples that work without the model</h3>
      <div className="examples">
        {examples.map(({ id, title }) => (
          <button key={id} disabled={isBusy(change)} onClick={() => call("tryExample", id)}>
            {title}
          </button>
        ))}
      </div>
    </section>
  );
}

const STATUS: Record<Change["status"], { label: string; tone: string }> = {
  reviewed: { label: "Waiting for approval", tone: "" },
  rolling_out: { label: "Rolling out", tone: "" },
  removing: { label: "Removing", tone: "" },
  live: { label: "Live", tone: "good" },
  rolled_back: { label: "Rolled back", tone: "warn" },
  needs_attention: { label: "Needs attention", tone: "bad" },
  expired: { label: "Expired", tone: "" },
};

function Review({ change, call }: { change: Change; call: Call }) {
  const [reasons, setReasons] = useState<Record<string, string>>(change.overrides);
  const { findings, accounts } = change.review;
  const failed = findings.filter(({ level }) => level === "fail");
  const open = openFailures(findings, reasons);
  const deciding = change.status === "reviewed";
  const stuck = accounts.filter(({ id }) => change.shares[id] === "stuck").map(({ name }) => name);
  const ended = change.status === "rolled_back" || change.status === "expired" || change.status === "live";

  return (
    <section>
      <div className="title">
        <h2>Rule</h2>
        <span className={`badge ${failed.length > 0 ? "bad" : "good"}`}>{failed.length > 0 ? "Gate: fail" : "Gate: pass"}</span>
        <span className={`badge ${STATUS[change.status].tone}`}>{STATUS[change.status].label}</span>
      </div>
      <p className="reading">{change.reading}</p>
      <code>{change.expression}</code>

      {change.status === "needs_attention" && (
        <div className="notice bad" role="alert">
          <strong>Still has the rule: {stuck.join(", ")}</strong>
          <p>{change.reason}</p>
          <p>New changes are refused until this is cleared.</p>
          <button className="primary" onClick={() => call("retryRemoval", change.id)}>
            Try the removal again
          </button>
        </div>
      )}
      {ended && change.reason && (
        <div className={`notice ${STATUS[change.status].tone}`} role="status">
          <p>{change.reason}</p>
        </div>
      )}

      <ul className="findings">
        {[...findings]
          .sort((a, b) => a.level.localeCompare(b.level))
          .map((finding) => (
            <li key={finding.id}>
              <span className={`badge ${finding.level === "fail" ? "bad" : "warn"}`}>{finding.level === "fail" ? "Fail" : "Warn"}</span>
              <div>
                <p>{finding.message}</p>
                {finding.level === "fail" && !finding.overridable && <p className="quiet">This cannot be overridden.</p>}
                {finding.overridable &&
                  (deciding ? (
                    <label>
                      <span className="quiet">Override: {finding.overrideEffect}</span>
                      <input
                        value={reasons[finding.id] ?? ""}
                        maxLength={500}
                        placeholder="Written reason"
                        onChange={(event) => setReasons({ ...reasons, [finding.id]: event.target.value })}
                      />
                    </label>
                  ) : (
                    change.overrides[finding.id] && <p className="quiet">Overridden: “{change.overrides[finding.id]}”</p>
                  ))}
              </div>
            </li>
          ))}
        {findings.length === 0 && <li>No problems found.</li>}
      </ul>

      <div className="actions">
        {deciding && (
          <button className="primary" disabled={open.length > 0 || !change.workflowId} onClick={() => call("approve", change.id, reasons)}>
            Approve and roll out
          </button>
        )}
        {(deciding || ended) && <button onClick={() => call("reviewAgain")}>Review again</button>}
        {deciding && open.length > 0 && (
          <span className="quiet">
            {open.length} {open.length === 1 ? "failure needs" : "failures need"} a fix or a written reason.
          </span>
        )}
      </div>
    </section>
  );
}

const SHARE = {
  waiting: { label: "Waiting", tone: "" },
  shared: { label: "Has the rule", tone: "good" },
  removed: { label: "Removed", tone: "" },
  stuck: { label: "Still has the rule", tone: "bad" },
};

function Accounts({
  accounts,
  removalsFail,
  change,
  call,
}: {
  accounts: Account[];
  removalsFail: boolean;
  change: Change | null;
  call: Call;
}) {
  return (
    <section>
      <h2>Accounts</h2>
      <table>
        <thead>
          <tr>
            <th>Account</th>
            <th>Own rules</th>
            <th>This rule</th>
            <th>
              <span className="hidden">Demo control</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => {
            const share = change?.shares[account.id];
            const leftOut = change && !change.review.accounts.find(({ id }) => id === account.id)?.eligible;
            return (
              <tr key={account.id}>
                <td>
                  {account.name}
                  <span className="quiet block">{account.hosts.join(", ")}</span>
                </td>
                <td>
                  {account.localRules.length || "None"}
                  {!account.entitled && <span className="quiet block">No Enterprise WAF</span>}
                </td>
                <td>
                  {share === "waiting" && change?.status !== "rolling_out" ? (
                    "Not shared"
                  ) : share ? (
                    <span className={`badge ${SHARE[share].tone}`}>{SHARE[share].label}</span>
                  ) : leftOut ? (
                    "Not covered"
                  ) : (
                    "–"
                  )}
                </td>
                <td>
                  <button onClick={() => call("addLocalRule", account.id)} aria-label={`Add a local rule to ${account.name}`}>
                    Add local rule
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <label className="switch">
        <input type="checkbox" checked={removalsFail} onChange={(event) => call("setRemovalsFail", event.target.checked)} />
        Make removing a share fail
      </label>
    </section>
  );
}

function Log({ entries }: { entries: LogEntry[] }) {
  return (
    <section>
      <h2>Log</h2>
      {entries.length === 0 && <p className="quiet">Nothing yet.</p>}
      <ol className="log">
        {entries.toReversed().map(({ key, at, message }) => (
          <li key={key}>
            <time dateTime={at}>{new Date(at).toLocaleTimeString()}</time>
            <span>{message}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
