export type AttributeKind = "deterministic" | "clef" | "clairic";

/** One computed attribute for one message, as stored in `attribute_values`. */
export interface AttributeValue {
  attributeId: string;
  version: string;
  kind: AttributeKind;
  /** Headline number: probability of yes / of the chosen option, weighted score, or 1/0. */
  score: number | null;
  /** Headline label: yes/no, chosen option, score level, or an extraction summary. */
  label: string | null;
  /** The full answer: distributions, extracted fields with confidences, evidence. */
  value: unknown;
}

export type AnalysisStatus = "analyzed" | "skipped_from_me";

export interface AnalysisStore {
  getOwnerAddresses(): Promise<string[]>;
  /** Values for a message, newest per attribute. */
  getAttributeValues(messageId: string): Promise<AttributeValue[]>;
  saveAttributeValues(messageId: string, values: AttributeValue[]): Promise<void>;
  markAnalyzed(messageId: string, status: AnalysisStatus): Promise<void>;
  hasAnalysis(messageId: string): Promise<boolean>;
}
