import { describe, expect, it } from "vitest";
import { JmapHttpError, JmapMethodError } from "../src/jmap/client";
import type { ChangesResponse, Email, Identity, Mailbox } from "../src/jmap/types";
import type { MailEvent, MailSource, MessageMeta, SyncStore } from "../src/sync/model";
import { STATE_KEYS, syncOnce } from "../src/sync/sync";

const NOW = new Date("2026-12-07T12:00:00Z");

function email(id: string, extra: Partial<Email> = {}): Email {
  return {
    id,
    threadId: `t-${id}`,
    mailboxIds: { inbox: true },
    keywords: {},
    receivedAt: "2026-12-07T11:00:00Z",
    from: [{ name: "Ann", email: "Ann@Example.com" }],
    subject: `subject ${id}`,
    ...extra,
  };
}

class FakeStore implements SyncStore {
  state = new Map<string, string>();
  messages = new Map<string, MessageMeta>();
  mailboxes: Mailbox[] = [];
  identities: Identity[] = [];
  async getState(k: string) { return this.state.get(k) ?? null; }
  async setState(k: string, v: string) { this.state.set(k, v); }
  async upsertMessages(ms: MessageMeta[]) { for (const m of ms) this.messages.set(m.id, m); }
  async deleteMessages(ids: string[]) { for (const id of ids) this.messages.delete(id); }
  async replaceMailboxes(m: Mailbox[]) { this.mailboxes = m; }
  async replaceIdentities(i: Identity[]) { this.identities = i; }
}

class FakeSource implements MailSource {
  emails = new Map<string, Email>();
  currentState = "s1";
  changes: (ChangesResponse | Error)[] = [];
  changeCalls: string[] = [];
  async emailState() { return this.currentState; }
  async emailChanges(since: string) {
    this.changeCalls.push(since);
    const next = this.changes.shift();
    if (!next) return { oldState: since, newState: since, hasMoreChanges: false, created: [], updated: [], destroyed: [] };
    if (next instanceof Error) throw next;
    return next;
  }
  async queryEmailIdsSince(after: Date) {
    return [...this.emails.values()].filter((e) => Date.parse(e.receivedAt) >= after.getTime()).map((e) => e.id);
  }
  async queryEmailIds(filter: Record<string, unknown>, limit: number) {
    return [...this.emails.values()].filter((e) => e.mailboxIds[String(filter.inMailbox)]).slice(0, limit).map((e) => e.id);
  }
  async getEmails(ids: string[]) { return ids.flatMap((id) => this.emails.get(id) ?? []); }
  async getMailboxes() {
    return {
      state: "m1",
      list: [
        { id: "inbox", name: "Inbox", parentId: null, role: "inbox", sortOrder: 0 },
        { id: "sent", name: "Sent", parentId: null, role: "sent", sortOrder: 1 },
      ],
    };
  }
  identitiesError?: Error;
  async getIdentities() {
    if (this.identitiesError) throw this.identitiesError;
    return [{ id: "i1", name: "Me", email: "Me@Example.com" }];
  }
}

function setup() {
  const source = new FakeSource();
  const store = new FakeStore();
  const published: MailEvent[] = [];
  const deps = { source, store, sink: { publish: async (e: MailEvent[]) => void published.push(...e) } };
  const run = () => syncOnce(deps, { backfillDays: 30, now: () => NOW });
  return { source, store, published, run };
}

describe("syncOnce", () => {
  it("backfills recent metadata on first run without publishing events", async () => {
    const { source, store, published, run } = setup();
    source.emails.set("a", email("a"));
    source.emails.set("old", email("old", { receivedAt: "2026-01-01T00:00:00Z" }));

    const result = await run();

    expect(result).toMatchObject({ mode: "backfill", backfilled: 1, mailboxesRefreshed: true });
    expect([...store.messages.keys()]).toEqual(["a"]);
    expect(store.messages.get("a")).toMatchObject({ fromEmail: "ann@example.com", mailboxIds: ["inbox"] });
    expect(store.state.get(STATE_KEYS.emailState)).toBe("s1");
    expect(store.identities).toHaveLength(1);
    expect(store.mailboxes).toHaveLength(2);
    expect(published).toEqual([]);
  });

  it("follows changes, paging through hasMoreChanges, and publishes events", async () => {
    const { source, store, published, run } = setup();
    store.state.set(STATE_KEYS.emailState, "s1");
    store.messages.set("gone", {} as MessageMeta);
    source.emails.set("new1", email("new1"));
    source.emails.set("new2", email("new2"));
    source.emails.set("upd", email("upd", { keywords: { $seen: true } }));
    source.changes = [
      { oldState: "s1", newState: "s2", hasMoreChanges: true, created: ["new1"], updated: ["upd"], destroyed: [] },
      { oldState: "s2", newState: "s3", hasMoreChanges: false, created: ["new2"], updated: [], destroyed: ["gone"] },
    ];

    const result = await run();

    expect(result).toMatchObject({ mode: "incremental", created: 2, updated: 1, destroyed: 1 });
    expect(source.changeCalls).toEqual(["s1", "s2"]);
    expect(store.state.get(STATE_KEYS.emailState)).toBe("s3");
    expect(store.messages.has("gone")).toBe(false);
    expect(store.messages.get("upd")?.keywords).toEqual(["$seen"]);
    expect(published.map((e) => [e.type, e.emailId])).toEqual([
      ["email.created", "new1"],
      ["email.updated", "upd"],
      ["email.created", "new2"],
    ]);
  });

  it("re-backfills when the server cannot calculate changes", async () => {
    const { source, store, published, run } = setup();
    store.state.set(STATE_KEYS.emailState, "ancient");
    source.currentState = "s9";
    source.emails.set("a", email("a"));
    source.changes = [new JmapMethodError("Email/changes", "cannotCalculateChanges")];

    const result = await run();

    expect(result.mode).toBe("backfill");
    expect(store.state.get(STATE_KEYS.emailState)).toBe("s9");
    expect(published).toEqual([]);
  });

  it("propagates other errors without advancing state", async () => {
    const { source, store, run } = setup();
    store.state.set(STATE_KEYS.emailState, "s1");
    source.changes = [new Error("network down")];

    await expect(run()).rejects.toThrow("network down");
    expect(store.state.get(STATE_KEYS.emailState)).toBe("s1");
  });

  it("skips the mailbox refresh when idle and recently refreshed", async () => {
    const { store, run } = setup();
    store.state.set(STATE_KEYS.emailState, "s1");
    store.state.set(STATE_KEYS.mailboxesRefreshedAt, new Date(NOW.getTime() - 60_000).toISOString());

    const result = await run();

    expect(result.mailboxesRefreshed).toBe(false);
  });

  it("derives identities from the Sent mailbox when the token can't use Identity/get", async () => {
    const { source, store, run } = setup();
    // The response Fastmail gives a read-only token.
    source.identitiesError = new JmapHttpError(
      403,
      JSON.stringify({ status: "403", type: "urn:ietf:params:jmap:error:unknownCapability" }),
    );
    source.emails.set("s1", email("s1", { mailboxIds: { sent: true }, from: [{ name: "Alan", email: "Alan@Example.com" }] }));
    source.emails.set("s2", email("s2", { mailboxIds: { sent: true }, from: [{ name: "Alan", email: "alan@example.com" }] }));
    source.emails.set("in", email("in"));

    const result = await run();

    expect(result.mode).toBe("backfill");
    expect(store.identities).toEqual([{ id: "sent:alan@example.com", name: "Alan", email: "alan@example.com" }]);
  });

  it("keeps the backfill position when a later step fails", async () => {
    const { source, store, run } = setup();
    source.identitiesError = new Error("network down");
    source.emails.set("a", email("a"));

    await expect(run()).rejects.toThrow("network down");
    // Next cycle follows changes instead of re-downloading everything.
    expect(store.state.get(STATE_KEYS.emailState)).toBe("s1");
    expect(store.messages.has("a")).toBe(true);
  });
});
