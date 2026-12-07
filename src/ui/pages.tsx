import { CATALOG, type AttributeDef } from "../analysis/catalog";
import type { ClairicAnswer, ClefAnswer } from "../analysis/models";
import type { AttributeValue } from "../analysis/types";
import { Bar, Layout, pct, Time } from "./layout";

export interface MessageRow {
  id: string;
  threadId: string;
  receivedAt: string;
  from: { name: string | null; email: string }[];
  subject: string | null;
  preview: string | null;
  analysisStatus: string | null;
  analyzedAt: string | null;
  values: Map<string, AttributeValue>;
}

export interface CallStats {
  calls: number;
  errors: number;
  inputTokens: number;
  avgLatencyMs: number | null;
}

const defs = new Map(CATALOG.map((d) => [d.id, d] as const));

// Signals shown as chips in the list, in this order.
const LIST_SIGNALS = [
  "needs_reply",
  "is_receipt",
  "event_kind",
  "is_cub_scouts",
  "is_home_renovation",
  "is_inbound_recruiter",
  "is_active_thread",
  "has_been_replied_to",
  "has_calendar_invite",
];
const SHORT: Record<string, string> = {
  needs_reply: "reply",
  is_receipt: "receipt",
  is_cub_scouts: "scouts",
  is_home_renovation: "reno",
  is_inbound_recruiter: "recruiter",
  is_active_thread: "active thread",
  has_been_replied_to: "replied",
  has_calendar_invite: ".ics",
};
const UNSURE_LOW = 0.3;
const UNSURE_HIGH = 0.7;

function Chip(p: { v: AttributeValue }) {
  const { v } = p;
  const name = SHORT[v.attributeId] ?? v.attributeId;
  if (v.kind === "deterministic") return v.score === 1 ? <span class="chip">{name}</span> : null;
  if (v.attributeId === "event_kind") {
    const a = v.value as Extract<ClefAnswer, { type: "choice" }>;
    const pEvent = 1 - (a.probabilities.not_event ?? 0);
    if (pEvent < UNSURE_LOW) return null;
    const cls = pEvent >= UNSURE_HIGH ? (pEvent >= 0.9 ? "hi" : "mid") : "unsure";
    return <span class={`chip ${cls}`}>{`event: ${v.label} ${pct(v.score ?? 0)}`}</span>;
  }
  const s = v.score ?? 0;
  if (s < UNSURE_LOW) return null;
  const cls = s >= UNSURE_HIGH ? (s >= 0.9 ? "hi" : "mid") : "unsure";
  return <span class={`chip ${cls}`}>{`${name} ${pct(s)}`}</span>;
}

function Attention(p: { v: AttributeValue | undefined }) {
  if (!p.v) return <span class="muted">—</span>;
  const a = p.v.value as Extract<ClefAnswer, { type: "score" }>;
  return (
    <span title={`weighted score ${a.score.toFixed(2)}, confidence ${pct(a.confidence)}`}>
      {p.v.label} <span class="muted small">{a.score.toFixed(1)}</span>
    </span>
  );
}

export function MessagesPage(p: { rows: MessageRow[]; stats: CallStats; nextBefore: string | null }) {
  return (
    <Layout title="Messages">
      <h1>Messages</h1>
      <div class="stats small">
        <div>
          <b>{p.stats.calls}</b>model calls, 24h
        </div>
        <div>
          <b>{p.stats.inputTokens.toLocaleString()}</b>input tokens
        </div>
        <div>
          <b>{p.stats.avgLatencyMs === null ? "—" : `${p.stats.avgLatencyMs} ms`}</b>avg latency
        </div>
        <div>
          <b>{p.stats.errors}</b>errors
        </div>
      </div>
      <div class="toolbar">
        <form method="post" action="/analyze-recent">
          <input type="hidden" name="days" value="7" />
          <button type="submit">Analyze unanalyzed mail from the last 7 days</button>
        </form>
        <span class="muted small">
          Chips: <span class="chip hi">≥90%</span>
          <span class="chip mid">70–90%</span>
          <span class="chip unsure">30–70% (uncertain)</span>
        </span>
      </div>
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>From</th>
            <th>Subject</th>
            <th>Attention</th>
            <th>Signals</th>
          </tr>
        </thead>
        <tbody>
          {p.rows.map((r) => (
            <tr class="row">
              <td class="when">
                <Time iso={r.receivedAt} />
              </td>
              <td class="from" title={r.from[0]?.email}>
                {r.from[0]?.name || r.from[0]?.email || ""}
              </td>
              <td>
                <a class="subject" href={`/messages/${encodeURIComponent(r.id)}`}>
                  {r.subject || "(no subject)"}
                </a>
                {r.values.get("receipt")?.label && (
                  <div class="small muted">🧾 {r.values.get("receipt")!.label}</div>
                )}
                {r.values.get("event")?.label && <div class="small muted">📅 {r.values.get("event")!.label}</div>}
              </td>
              <td>
                {r.analysisStatus === "skipped_from_me" ? (
                  <span class="muted small">from me</span>
                ) : r.analysisStatus ? (
                  <Attention v={r.values.get("attention")} />
                ) : (
                  <span class="muted small">not analyzed</span>
                )}
              </td>
              <td>
                {LIST_SIGNALS.map((id) => {
                  const v = r.values.get(id);
                  return v ? <Chip v={v} /> : null;
                })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {p.nextBefore && (
        <p>
          <a href={`/messages?before=${encodeURIComponent(p.nextBefore)}`}>Older →</a>
        </p>
      )}
    </Layout>
  );
}

export interface ModelCallRow {
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number;
  error: string | null;
  created_at: string;
}

export function MessagePage(p: {
  row: MessageRow;
  allValues: (AttributeValue & { computedAt: string })[];
  currentVersions: Map<string, string>;
  calls: ModelCallRow[];
}) {
  const { row } = p;
  const byKind = (kind: AttributeDef["kind"]) => CATALOG.filter((d) => d.kind === kind);
  const latest = row.values;
  const older = p.allValues.filter((v) => latest.get(v.attributeId)?.version !== v.version);

  return (
    <Layout title={row.subject ?? "Message"}>
      <p class="small">
        <a href="/messages">← Messages</a>
      </p>
      <h1>{row.subject || "(no subject)"}</h1>
      <div class="muted">
        {row.from.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(", ")} · <Time iso={row.receivedAt} long />
      </div>
      {row.preview && <p class="muted small">{row.preview}</p>}

      <div class="toolbar">
        <form method="post" action={`/messages/${encodeURIComponent(row.id)}/analyze`}>
          <button type="submit">{row.analysisStatus ? "Re-analyze (recompute model answers)" : "Analyze"}</button>
        </form>
        <span class="muted small">
          {row.analysisStatus ? (
            <>
              {row.analysisStatus} · <Time iso={row.analyzedAt} long />
            </>
          ) : (
            "Not analyzed yet"
          )}
          {" · "}
          <a href={`/api/messages/${encodeURIComponent(row.id)}/attributes`}>JSON</a>
        </span>
      </div>

      <h2>Decisions (Clef)</h2>
      <table>
        <tbody>
          {byKind("clef").map((d) => (
            <ClefRow def={d} v={latest.get(d.id)} current={p.currentVersions.get(d.id)} />
          ))}
        </tbody>
      </table>

      <h2>Extractions (Clairic)</h2>
      {byKind("clairic").map((d) => (
        <ClairicBlock def={d} v={latest.get(d.id)} />
      ))}

      <h2>Deterministic</h2>
      <table>
        <tbody>
          {byKind("deterministic").map((d) => {
            const v = latest.get(d.id);
            const val = v?.value as { value: boolean; evidence: string } | undefined;
            return (
              <tr>
                <td style="width:200px">
                  <b>{d.id}</b>
                  <div class="small muted">{d.description}</div>
                </td>
                <td style="width:60px">{v ? v.label : <span class="muted">—</span>}</td>
                <td class="small muted">{val?.evidence}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2>Model calls</h2>
      {p.calls.length ? (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Model</th>
              <th>Input tokens</th>
              <th>Latency</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {p.calls.map((c) => (
              <tr>
                <td class="when">
                  <Time iso={c.created_at} long />
                </td>
                <td>{c.model}</td>
                <td>{c.input_tokens ?? "—"}</td>
                <td>{c.latency_ms} ms</td>
                <td class="small">{c.error ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="muted small">None.</p>
      )}

      {older.length > 0 && (
        <>
          <h2>Earlier versions</h2>
          <table>
            <tbody>
              {older.map((v) => (
                <tr>
                  <td>{v.attributeId}</td>
                  <td class="small muted">v {v.version}</td>
                  <td>
                    {v.label ?? "—"} {v.score !== null && <span class="muted small">{v.score.toFixed(2)}</span>}
                  </td>
                  <td class="when small">
                    <Time iso={v.computedAt} long />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Layout>
  );
}

function ClefRow(p: { def: AttributeDef; v: AttributeValue | undefined; current: string | undefined }) {
  const { def, v } = p;
  const q = def.kind === "clef" ? def.question : null;
  const a = v?.value as (ClefAnswer & { model?: string }) | undefined;
  return (
    <tr>
      <td style="width:240px">
        <b>{def.id}</b>
        <div class="small muted">{q?.instructions}</div>
        {v && (
          <div class="small muted">
            v {v.version}
            {v.version !== p.current && " (outdated)"}
            {a?.model && ` · ${a.model}`}
          </div>
        )}
      </td>
      <td>
        {!a ? (
          <span class="muted">—</span>
        ) : a.type === "noul" ? (
          <>
            <Bar value={a.noul} />
            {pct(a.noul)} yes
          </>
        ) : (
          <Distribution answer={a} def={def} />
        )}
      </td>
    </tr>
  );
}

function Distribution(p: { answer: Exclude<ClefAnswer, { type: "noul" }>; def: AttributeDef }) {
  const { answer } = p;
  const levels = p.def.kind === "clef" && p.def.question.type === "score" ? p.def.question.criteria : null;
  const entries = Object.entries(answer.probabilities);
  return (
    <>
      <div class="small muted">
        {answer.type === "score" ? `weighted score ${answer.score.toFixed(2)} · ` : ""}confidence {pct(answer.confidence)}
      </div>
      <table class="dist">
        <tbody>
          {entries.map(([k, prob]) => (
            <tr>
              <td>
                <Bar value={prob} />
              </td>
              <td style="width:48px">{pct(prob)}</td>
              <td>{levels ? levels[Number(k)]?.split(":")[0] ?? k : k}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function fmtValue(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function ClairicBlock(p: { def: AttributeDef; v: AttributeValue | undefined }) {
  const { def, v } = p;
  if (def.kind !== "clairic") return null;
  const val = v?.value as
    | { gated: true; gateProbability: number }
    | { fields: Record<string, ClairicAnswer & { text?: string }>; gateProbability: number }
    | undefined;
  const gate = "options" in def.gate ? `${def.gate.attribute} ∈ {${def.gate.options.join(", ")}}` : def.gate.attribute;
  return (
    <div style="margin-bottom:12px">
      <b>{def.id}</b>{" "}
      <span class="small muted">
        runs when {gate} ≥ {pct(def.gate.minProbability)}
        {val && ` (was ${pct(val.gateProbability)})`}
      </span>
      {!val ? (
        <div class="muted small">—</div>
      ) : "gated" in val ? (
        <div class="muted small">Not extracted: gate not met.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Field</th>
              <th>Value</th>
              <th>Confidence</th>
              <th>P(null)</th>
              <th>Source text</th>
            </tr>
          </thead>
          <tbody>
            {Object.keys(def.fields).map((name) => {
              const a = val.fields[name];
              return (
                <tr>
                  <td>{name}</td>
                  <td>
                    {a ? fmtValue(a.value) : "—"}
                    {a && a.value === null && a.guess !== undefined && a.guess !== null && (
                      <span class="small muted"> (guess: {fmtValue(a.guess)})</span>
                    )}
                  </td>
                  <td>{typeof a?.confidence === "number" ? pct(a.confidence) : "—"}</td>
                  <td>{typeof a?.p_null === "number" ? pct(a.p_null) : "—"}</td>
                  <td class="small muted">{a?.text ?? ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
