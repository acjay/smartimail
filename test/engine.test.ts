import { beforeEach, describe, expect, it } from "vitest";
import { CATALOG, catalogVersions } from "../src/analysis/catalog";
import { threadAttributes } from "../src/analysis/deterministic";
import { analyzeMessage, refreshThreadAttributes, type AnalysisSource } from "../src/analysis/engine";
import {
  workersAiRunner,
  type ClairicField,
  type ClairicResponse,
  type ClefQuestion,
  type ClefResponse,
  type ModelRunner,
} from "../src/analysis/models";
import type { AnalysisStatus, AnalysisStore, AttributeValue } from "../src/analysis/types";
import type { Email, EmailWithBody } from "../src/jmap/types";

const NOW = new Date("2026-12-07T12:00:00Z");
const ME = "me@example.com";

function mail(id: string, extra: Partial<EmailWithBody> = {}): EmailWithBody {
  return {
    id,
    threadId: "t1",
    mailboxIds: { inbox: true },
    keywords: {},
    receivedAt: "2026-12-07T10:00:00Z",
    from: [{ name: "Shop", email: "orders@shop.example" }],
    to: [{ name: null, email: ME }],
    subject: "Your order",
    textBody: [{ partId: "1", blobId: null, type: "text/plain" }],
    bodyValues: { "1": { value: "Thanks for your order of $42.18. Order #A123." } },
    ...extra,
  };
}

class FakeSource implements AnalysisSource {
  emails = new Map<string, EmailWithBody>();
  async getEmailWithBody(id: string) { return this.emails.get(id) ?? null; }
  async getThreadEmails(threadId: string) { return [...this.emails.values()].filter((e) => e.threadId === threadId); }
}

class FakeStore implements AnalysisStore {
  values = new Map<string, AttributeValue[]>();
  analyzed = new Map<string, AnalysisStatus>();
  async getOwnerAddresses() { return [ME]; }
  async getAttributeValues(id: string) {
    const latest = new Map<string, AttributeValue>();
    for (const v of this.values.get(id) ?? []) latest.set(v.attributeId, v);
    return [...latest.values()];
  }
  async saveAttributeValues(id: string, vs: AttributeValue[]) {
    this.values.set(id, [...(this.values.get(id) ?? []), ...vs]);
  }
  async markAnalyzed(id: string, s: AnalysisStatus) { this.analyzed.set(id, s); }
  async hasAnalysis(id: string) { return this.analyzed.has(id); }
  latest(id: string, attr: string) {
    return (this.values.get(id) ?? []).filter((v) => v.attributeId === attr).at(-1);
  }
}

class FakeModels implements ModelRunner {
  clefCalls: { model: string; state: unknown; questions: Record<string, ClefQuestion> }[] = [];
  clairicCalls: { state: string; fields: Record<string, ClairicField>; referenceDate: string }[] = [];
  receiptP = 0.95;
  eventProbs: Record<string, number> = { invitation: 0.05, ticket_or_reservation: 0.05, reminder: 0, announcement: 0, not_event: 0.9 };

  async clef(model: string, state: unknown, questions: Record<string, ClefQuestion>): Promise<ClefResponse> {
    this.clefCalls.push({ model, state, questions });
    const answers: ClefResponse["answers"] = {};
    for (const [id, q] of Object.entries(questions)) {
      if (q.type === "noul") answers[id] = { type: "noul", noul: id === "is_receipt" ? this.receiptP : 0.02 };
      else if (q.type === "choice") {
        const [choice] = Object.entries(this.eventProbs).sort((a, b) => b[1] - a[1])[0]!;
        answers[id] = { type: "choice", choice, probabilities: this.eventProbs, confidence: 0.8 };
      } else
        answers[id] = {
          type: "score",
          score: 1.2,
          legend: {},
          probabilities: { "0": 0.1, "1": 0.6, "2": 0.3, "3": 0, "4": 0 },
          confidence: 0.6,
        };
    }
    return { model: "clef-27b", answers, usage: { input_tokens: 500, output_tokens: 0 } };
  }

  async clairic(state: string, fields: Record<string, ClairicField>, referenceDate: string): Promise<ClairicResponse> {
    this.clairicCalls.push({ state, fields, referenceDate });
    const at = state.indexOf("$42.18");
    return {
      model: "clairic-27b",
      truncated: false,
      usage: { input_tokens: 400, output_tokens: 20 },
      answers: {
        "receipt.merchant": { type: "text", value: "Shop", confidence: 0.9, span: [6, 10] },
        "receipt.total": { type: "number", value: 42.18, confidence: 0.97, span: [at + 1, at + 6] },
        "receipt.currency": { type: "enum", value: "USD", confidence: 0.99 },
      },
    };
  }
}

let source: FakeSource, store: FakeStore, models: FakeModels;
const deps = () => ({ source, store, models, clefModel: "clef" as const, now: () => NOW });

beforeEach(() => {
  source = new FakeSource();
  store = new FakeStore();
  models = new FakeModels();
});

describe("analyzeMessage", () => {
  it("asks every Clef question in one call, then extracts only gated-in groups", async () => {
    source.emails.set("e1", mail("e1"));

    const result = await analyzeMessage(deps(), "e1");

    expect(result).toMatchObject({ status: "analyzed", modelCalls: ["clef", "clairic"] });
    expect(models.clefCalls).toHaveLength(1);
    const clefIds = CATALOG.filter((d) => d.kind === "clef").map((d) => d.id);
    expect(Object.keys(models.clefCalls[0]!.questions).sort()).toEqual(clefIds.sort());
    expect(models.clefCalls[0]!.state).toMatchObject({ mailbox_owner: { addresses: [ME] } });

    // Receipt gate passed (0.95 ≥ 0.7); event gate failed (0.1 < 0.6).
    const fields = Object.keys(models.clairicCalls[0]!.fields);
    expect(fields.every((f) => f.startsWith("receipt."))).toBe(true);
    expect(models.clairicCalls[0]!.referenceDate).toBe("2026-12-07");

    expect(store.latest("e1", "is_receipt")).toMatchObject({ score: 0.95, label: "yes", kind: "clef" });
    expect(store.latest("e1", "attention")).toMatchObject({ score: 1.2, label: "Someday" });
    expect(store.latest("e1", "event_kind")).toMatchObject({ label: "not_event", score: 0.9 });
    expect(store.latest("e1", "receipt")).toMatchObject({ label: "Shop · 42.18 USD" });
    const receipt = store.latest("e1", "receipt")!.value as { fields: Record<string, { text?: string }> };
    expect(receipt.fields.total!.text).toBe("42.18");
    expect(store.latest("e1", "event")!.value).toMatchObject({ gated: true });
    expect(store.latest("e1", "is_from_me")).toMatchObject({ score: 0, label: "no" });
    expect(store.analyzed.get("e1")).toBe("analyzed");
  });

  it("extracts events when the summed gate options clear the threshold", async () => {
    models.receiptP = 0.1;
    models.eventProbs = { invitation: 0.35, ticket_or_reservation: 0.3, reminder: 0.1, announcement: 0.05, not_event: 0.2 };
    source.emails.set("e1", mail("e1"));

    await analyzeMessage(deps(), "e1");

    const fields = Object.keys(models.clairicCalls[0]!.fields);
    expect(fields.every((f) => f.startsWith("event."))).toBe(true);
    expect(store.latest("e1", "receipt")!.value).toMatchObject({ gated: true });
  });

  it("skips model calls when current values exist, and recomputes with force", async () => {
    source.emails.set("e1", mail("e1"));
    await analyzeMessage(deps(), "e1");

    const again = await analyzeMessage(deps(), "e1");
    expect(again.modelCalls).toEqual([]);
    expect(models.clefCalls).toHaveLength(1);

    const forced = await analyzeMessage(deps(), "e1", { force: true });
    expect(forced.modelCalls).toEqual(["clef", "clairic"]);
  });

  it("doesn't classify my own messages, but refreshes the thread for analyzed siblings", async () => {
    source.emails.set("in", mail("in"));
    await analyzeMessage(deps(), "in");
    expect(store.latest("in", "has_been_replied_to")).toMatchObject({ label: "no" });

    source.emails.set("mine", mail("mine", { from: [{ name: "Me", email: "Me@Example.com" }], receivedAt: "2026-12-07T11:00:00Z" }));
    const result = await analyzeMessage(deps(), "mine");

    expect(result).toMatchObject({ status: "skipped_from_me", modelCalls: [], refreshedSiblings: ["in"] });
    expect(models.clefCalls).toHaveLength(1);
    expect(store.latest("in", "has_been_replied_to")).toMatchObject({ label: "yes" });
    expect(store.latest("in", "is_active_thread")).toMatchObject({ label: "yes" });
  });

  it("reports messages that no longer exist", async () => {
    expect((await analyzeMessage(deps(), "nope")).status).toBe("gone");
  });
});

describe("refreshThreadAttributes", () => {
  it("only touches analyzed messages and updates replied state", async () => {
    source.emails.set("e1", mail("e1"));
    expect(await refreshThreadAttributes(deps(), "e1", "t1")).toBe(false);

    await analyzeMessage(deps(), "e1");
    source.emails.set("e1", mail("e1", { keywords: { $answered: true } }));
    expect(await refreshThreadAttributes(deps(), "e1", "t1")).toBe(true);
    expect(store.latest("e1", "has_been_replied_to")).toMatchObject({ label: "yes" });
  });
});

describe("threadAttributes", () => {
  const owners = new Set([ME]);
  const target: Email = { id: "a", threadId: "t", mailboxIds: {}, keywords: {}, receivedAt: "2026-12-05T00:00:00Z" };
  const mine = (id: string, at: string, extra: Partial<Email> = {}): Email => ({
    id, threadId: "t", mailboxIds: {}, keywords: {}, receivedAt: at, from: [{ name: null, email: ME }], ...extra,
  });

  it("ignores drafts and old participation", () => {
    const attrs = threadAttributes(target, [target, mine("d", "2026-12-06T00:00:00Z", { keywords: { $draft: true } }), mine("old", "2026-09-01T00:00:00Z")], owners, NOW);
    expect(attrs.find((a) => a.id === "is_active_thread")!.value).toBe(false);
    expect(attrs.find((a) => a.id === "has_been_replied_to")!.value).toBe(false);
  });

  it("an earlier message from me makes the thread active but not replied", () => {
    const attrs = threadAttributes(target, [target, mine("m", "2026-12-04T00:00:00Z")], owners, NOW);
    expect(attrs.find((a) => a.id === "is_active_thread")!.value).toBe(true);
    expect(attrs.find((a) => a.id === "has_been_replied_to")!.value).toBe(false);
  });
});

describe("workersAiRunner", () => {
  it("sends the documented request shapes and logs usage", async () => {
    const runs: [string, unknown][] = [];
    const ai = { run: async (model: string, input: unknown) => (runs.push([model, input]), { usage: { input_tokens: 7, output_tokens: 0 }, answers: {} }) };
    const logs: unknown[] = [];
    const runner = workersAiRunner(ai as unknown as Ai, async (l) => void logs.push(l));

    await runner.clef("clef-flash", { a: 1 }, { q: { type: "noul", instructions: "?" } });
    await runner.clairic("text", { f: { type: "text" } }, "2026-12-07");

    expect(runs[0]).toEqual(["@cf/cloudflare/clef-flash", { model: "clef-flash", state: { a: 1 }, questions: { q: { type: "noul", instructions: "?" } } }]);
    expect(runs[1]).toEqual(["@cf/cloudflare/clairic", { model: "clairic", state: "text", fields: { f: { type: "text" } }, reference_date: "2026-12-07" }]);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ model: "@cf/cloudflare/clef-flash", inputTokens: 7, error: null });
  });

  it("logs failures", async () => {
    const ai = { run: async () => { throw new Error("boom"); } };
    const logs: { error: string | null }[] = [];
    const runner = workersAiRunner(ai as unknown as Ai, async (l) => void logs.push(l));
    await expect(runner.clairic("t", {}, "2026-01-01")).rejects.toThrow("boom");
    expect(logs[0]!.error).toContain("boom");
  });
});

describe("catalog versions", () => {
  it("are stable and change when wording changes", async () => {
    const v1 = await catalogVersions();
    expect(await catalogVersions()).toEqual(v1);
    const edited = CATALOG.map((d) =>
      d.id === "is_receipt" && d.kind === "clef" ? { ...d, question: { ...d.question, instructions: "Different?" } } : d,
    );
    const v2 = await catalogVersions(edited as typeof CATALOG);
    expect(v2.get("is_receipt")).not.toBe(v1.get("is_receipt"));
    expect(v2.get("needs_reply")).toBe(v1.get("needs_reply"));
  });
});
