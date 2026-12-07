import type { Email, EmailWithBody } from "../jmap/types";
import {
  CATALOG,
  catalogVersions,
  type AttributeDef,
  type ClairicAttribute,
  type ClefAttribute,
  type Gate,
} from "./catalog";
import { isFrom, messageAttributes, threadAttributes, type DeterministicResult } from "./deterministic";
import type { ClairicAnswer, ClairicField, ClefAnswer, ClefModel, ClefQuestion, ModelRunner } from "./models";
import { renderForModels } from "./text";
import type { AnalysisStore, AttributeValue } from "./types";

export interface AnalysisSource {
  getEmailWithBody(id: string): Promise<EmailWithBody | null>;
  getThreadEmails(threadId: string): Promise<Email[]>;
}

export interface AnalysisDeps {
  source: AnalysisSource;
  models: ModelRunner;
  store: AnalysisStore;
  clefModel: ClefModel;
  catalog?: AttributeDef[];
  now?: () => Date;
}

export interface AnalysisResult {
  status: "analyzed" | "skipped_from_me" | "gone";
  /** Which model calls ran ("clef", "clairic"). */
  modelCalls: string[];
  /** Thread siblings whose thread-dependent attributes were refreshed. */
  refreshedSiblings: string[];
}

/**
 * Full analysis of one message: deterministic attributes, then one Clef call
 * for all questions, then one Clairic call for any extractor whose gate passes.
 * Model calls are skipped when current-version values already exist, so
 * retries are cheap; `force` recomputes everything.
 */
export async function analyzeMessage(
  deps: AnalysisDeps,
  emailId: string,
  opts: { force?: boolean } = {},
): Promise<AnalysisResult> {
  const catalog = deps.catalog ?? CATALOG;
  const versions = await catalogVersions(catalog);
  const now = deps.now?.() ?? new Date();
  const result: AnalysisResult = { status: "analyzed", modelCalls: [], refreshedSiblings: [] };

  const email = await deps.source.getEmailWithBody(emailId);
  if (!email) return { ...result, status: "gone" };
  const [thread, ownerList] = await Promise.all([
    deps.source.getThreadEmails(email.threadId),
    deps.store.getOwnerAddresses(),
  ]);
  const owners = new Set(ownerList.map((a) => a.toLowerCase()));

  // 1. Deterministic.
  const threadAttrs = threadAttributes(email, thread, owners, now);
  const deterministic = [...messageAttributes(email, owners), ...threadAttrs];
  await deps.store.saveAttributeValues(emailId, deterministicValues(deterministic, versions));

  // My own message: don't classify it, but it may answer others in the thread.
  if (isFrom(email, owners)) {
    for (const sibling of thread) {
      if (sibling.id === emailId || isFrom(sibling, owners)) continue;
      if (!(await deps.store.hasAnalysis(sibling.id))) continue;
      const values = deterministicValues(threadAttributes(sibling, thread, owners, now), versions);
      await deps.store.saveAttributeValues(sibling.id, values);
      result.refreshedSiblings.push(sibling.id);
    }
    await deps.store.markAnalyzed(emailId, "skipped_from_me");
    return { ...result, status: "skipped_from_me" };
  }

  const existing = new Map(
    (await deps.store.getAttributeValues(emailId)).map((v) => [v.attributeId, v] as const),
  );
  const isCurrent = (id: string) => !opts.force && existing.get(id)?.version === versions.get(id);
  const rendered = renderForModels(email, {
    ownerAddresses: [...owners],
    threadMessageCount: thread.length,
    ownerHasReplied: threadAttrs.find((a) => a.id === "has_been_replied_to")?.value ?? false,
  });

  // 2. Clef: all decision questions in one call.
  const clefDefs = catalog.filter((d): d is ClefAttribute => d.kind === "clef");
  const clefValues = new Map<string, AttributeValue>();
  if (clefDefs.length && clefDefs.every((d) => isCurrent(d.id))) {
    for (const d of clefDefs) clefValues.set(d.id, existing.get(d.id)!);
  } else if (clefDefs.length) {
    const questions: Record<string, ClefQuestion> = Object.fromEntries(clefDefs.map((d) => [d.id, d.question]));
    const res = await deps.models.clef(deps.clefModel, rendered.json, questions);
    result.modelCalls.push("clef");
    for (const d of clefDefs) {
      const answer = res.answers[d.id];
      if (!answer) throw new Error(`Clef returned no answer for ${d.id}`);
      clefValues.set(d.id, clefValue(d, answer, versions.get(d.id)!, res.model));
    }
    await deps.store.saveAttributeValues(emailId, [...clefValues.values()]);
  }

  // 3. Clairic: extractors whose gate passes, combined into one call.
  const clairicDefs = catalog.filter((d): d is ClairicAttribute => d.kind === "clairic" && !isCurrent(d.id));
  const toExtract: ClairicAttribute[] = [];
  const gatedOut: AttributeValue[] = [];
  for (const d of clairicDefs) {
    const p = gateProbability(d.gate, clefValues);
    if (p >= d.gate.minProbability) toExtract.push(d);
    else
      gatedOut.push({
        attributeId: d.id,
        version: versions.get(d.id)!,
        kind: "clairic",
        score: null,
        label: null,
        value: { gated: true, gate: d.gate, gateProbability: p },
      });
  }
  if (gatedOut.length) await deps.store.saveAttributeValues(emailId, gatedOut);
  if (toExtract.length) {
    const fields: Record<string, ClairicField> = {};
    for (const d of toExtract) {
      for (const [name, spec] of Object.entries(d.fields)) fields[`${d.id}.${name}`] = spec;
    }
    const res = await deps.models.clairic(rendered.text, fields, (email.sentAt ?? email.receivedAt).slice(0, 10));
    result.modelCalls.push("clairic");
    await deps.store.saveAttributeValues(
      emailId,
      toExtract.map((d) => clairicValue(d, res.answers, versions.get(d.id)!, rendered.text, gateProbability(d.gate, clefValues))),
    );
  }

  await deps.store.markAnalyzed(emailId, "analyzed");
  return result;
}

/**
 * Cheap refresh after a message or its thread changes (read, replied, moved):
 * only thread-dependent deterministic attributes, and only for messages that
 * have already been analyzed.
 */
export async function refreshThreadAttributes(
  deps: Pick<AnalysisDeps, "source" | "store" | "catalog" | "now">,
  emailId: string,
  threadId: string,
): Promise<boolean> {
  if (!(await deps.store.hasAnalysis(emailId))) return false;
  const versions = await catalogVersions(deps.catalog ?? CATALOG);
  const [thread, ownerList] = await Promise.all([
    deps.source.getThreadEmails(threadId),
    deps.store.getOwnerAddresses(),
  ]);
  const target = thread.find((e) => e.id === emailId);
  if (!target) return false;
  const owners = new Set(ownerList.map((a) => a.toLowerCase()));
  const values = deterministicValues(threadAttributes(target, thread, owners, deps.now?.() ?? new Date()), versions);
  await deps.store.saveAttributeValues(emailId, values);
  return true;
}

function deterministicValues(results: DeterministicResult[], versions: Map<string, string>): AttributeValue[] {
  return results
    .filter((r) => versions.has(r.id))
    .map((r) => ({
      attributeId: r.id,
      version: versions.get(r.id)!,
      kind: "deterministic",
      score: r.value ? 1 : 0,
      label: r.value ? "yes" : "no",
      value: { value: r.value, evidence: r.evidence },
    }));
}

export function clefValue(def: ClefAttribute, answer: ClefAnswer, version: string, model: string): AttributeValue {
  const base = { attributeId: def.id, version, kind: "clef" as const };
  switch (answer.type) {
    case "noul":
      return { ...base, score: answer.noul, label: answer.noul >= 0.5 ? "yes" : "no", value: { ...answer, model } };
    case "choice":
      return {
        ...base,
        score: answer.probabilities[answer.choice] ?? null,
        label: answer.choice,
        value: { ...answer, model },
      };
    case "score": {
      // Label with the most probable level's short name ("Today: needs…" → "Today").
      const [top] = Object.entries(answer.probabilities).sort((a, b) => b[1] - a[1]);
      const levels = def.question.type === "score" ? def.question.criteria : [];
      const levelText = top ? levels[Number(top[0])] ?? String(answer.legend[top[0]] ?? top[0]) : "";
      return { ...base, score: answer.score, label: levelText.split(":")[0] ?? null, value: { ...answer, model } };
    }
  }
}

/** Probability mass a gate sees: yes-probability, or the sum over the listed options. */
export function gateProbability(gate: Gate, clef: Map<string, AttributeValue>): number {
  const v = clef.get(gate.attribute);
  if (!v) return 0;
  const answer = v.value as ClefAnswer;
  if ("options" in gate) {
    if (answer.type !== "choice") return 0;
    return gate.options.reduce((sum, o) => sum + (answer.probabilities[o] ?? 0), 0);
  }
  return answer.type === "noul" ? answer.noul : 0;
}

function clairicValue(
  def: ClairicAttribute,
  answers: Record<string, ClairicAnswer>,
  version: string,
  stateText: string,
  gateProbability: number,
): AttributeValue {
  const fields: Record<string, ClairicAnswer & { text?: string }> = {};
  for (const name of Object.keys(def.fields)) {
    const a = answers[`${def.id}.${name}`];
    if (!a) continue;
    // Keep the exact source text for spans so the UI can show where it came from.
    fields[name] = a.span ? { ...a, text: stateText.slice(a.span[0], a.span[1]) } : a;
  }
  return {
    attributeId: def.id,
    version,
    kind: "clairic",
    score: null,
    label: summarize(def.id, fields),
    value: { fields, gateProbability },
  };
}

function fmt(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  return Array.isArray(v) ? v.join(", ") : String(v);
}

function summarize(id: string, f: Record<string, ClairicAnswer>): string | null {
  const val = (k: string) => fmt(f[k]?.value);
  const parts =
    id === "receipt"
      ? [val("merchant"), [val("total"), val("currency")].filter(Boolean).join(" ") || null]
      : id === "event"
        ? [val("title"), val("start")]
        : Object.keys(f).slice(0, 2).map(val);
  const s = parts.filter(Boolean).join(" · ");
  return s || null;
}
