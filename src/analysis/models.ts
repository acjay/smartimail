// Request/response shapes for Workers AI decision (Clef) and extraction
// (Clairic) models, per developers.cloudflare.com/workers-ai/models/{clef,clairic}.

export type ClefQuestion =
  | { type: "noul"; instructions: string; criteria?: { true?: string; false?: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string | null> }
  | { type: "score"; instructions: string; criteria: string[] };

export type ClefAnswer =
  | { type: "noul"; noul: number }
  | { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
  | {
      type: "score";
      score: number;
      legend: Record<string, unknown>;
      probabilities: Record<string, number>;
      confidence: number;
    };

export interface ClefResponse {
  model: string;
  answers: Record<string, ClefAnswer>;
  usage: { input_tokens: number; output_tokens: number };
}

export interface ClairicField {
  type: "text" | "number" | "date" | "time" | "datetime" | "duration" | "boolean" | "enum" | "list";
  instructions?: string;
  decimals?: number;
  unit?: string;
  pattern?: string;
  enum?: string[];
  items?: "text" | "number" | "date";
  max_items?: number;
  null_threshold?: number;
}

/** Clairic answers carry many optional metadata fields; we keep them all. */
export interface ClairicAnswer {
  type: string;
  value: unknown;
  guess?: unknown;
  p_null?: number;
  confidence?: number;
  span?: [number, number] | null;
  [key: string]: unknown;
}

export interface ClairicResponse {
  model: string;
  answers: Record<string, ClairicAnswer>;
  truncated: boolean;
  usage: { input_tokens: number; output_tokens: number };
}

export type ClefModel = "clef" | "clef-flash";

export interface ModelCallLog {
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
  error: string | null;
}

/** Everything the engine needs from Workers AI; tests substitute a fake. */
export interface ModelRunner {
  clef(model: ClefModel, state: unknown, questions: Record<string, ClefQuestion>): Promise<ClefResponse>;
  clairic(state: string, fields: Record<string, ClairicField>, referenceDate: string): Promise<ClairicResponse>;
}

interface AiBinding {
  run(model: string, input: unknown): Promise<unknown>;
}

/** ModelRunner over the Workers AI binding, reporting every call to `onCall`. */
export function workersAiRunner(ai: Ai, onCall: (log: ModelCallLog) => Promise<void>): ModelRunner {
  const binding = ai as unknown as AiBinding;

  async function timed<T extends { usage?: { input_tokens: number; output_tokens: number } }>(
    model: string,
    input: unknown,
  ): Promise<T> {
    const started = Date.now();
    try {
      const res = (await binding.run(model, input)) as T;
      await onCall({
        model,
        inputTokens: res.usage?.input_tokens ?? null,
        outputTokens: res.usage?.output_tokens ?? null,
        latencyMs: Date.now() - started,
        error: null,
      });
      return res;
    } catch (err) {
      await onCall({ model, inputTokens: null, outputTokens: null, latencyMs: Date.now() - started, error: String(err) });
      throw err;
    }
  }

  return {
    clef: (model, state, questions) => timed(`@cf/cloudflare/${model}`, { model, state, questions }),
    clairic: (state, fields, referenceDate) =>
      timed("@cf/cloudflare/clairic", { model: "clairic", state, fields, reference_date: referenceDate }),
  };
}
