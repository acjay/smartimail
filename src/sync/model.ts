import type { Email, Identity, Mailbox } from "../jmap/types";

/** Row shape for the `messages` table. */
export interface MessageMeta {
  id: string;
  threadId: string;
  messageIdHeader: string | null;
  receivedAt: string;
  sentAt: string | null;
  from: { name: string | null; email: string }[];
  to: { name: string | null; email: string }[];
  cc: { name: string | null; email: string }[];
  fromEmail: string | null;
  subject: string | null;
  preview: string | null;
  listId: string | null;
  mailboxIds: string[];
  keywords: string[];
  hasAttachment: boolean;
  size: number | null;
}

export function toMessageMeta(email: Email): MessageMeta {
  const from = email.from ?? [];
  return {
    id: email.id,
    threadId: email.threadId,
    messageIdHeader: email.messageId?.[0] ?? null,
    receivedAt: email.receivedAt,
    sentAt: email.sentAt ?? null,
    from,
    to: email.to ?? [],
    cc: email.cc ?? [],
    fromEmail: from[0]?.email.toLowerCase() ?? null,
    subject: email.subject ?? null,
    preview: email.preview ?? null,
    listId: email["header:List-Id:asText"]?.trim() || null,
    mailboxIds: Object.keys(email.mailboxIds ?? {}).sort(),
    keywords: Object.keys(email.keywords ?? {}).sort(),
    hasAttachment: email.hasAttachment ?? false,
    size: email.size ?? null,
  };
}

/** Published to the engine queue for every live (non-backfill) change. */
export interface MailEvent {
  type: "email.created" | "email.updated";
  emailId: string;
  threadId: string;
  observedAt: string;
}

export interface SyncStore {
  getState(key: string): Promise<string | null>;
  setState(key: string, value: string): Promise<void>;
  upsertMessages(messages: MessageMeta[]): Promise<void>;
  deleteMessages(ids: string[]): Promise<void>;
  replaceMailboxes(mailboxes: Mailbox[]): Promise<void>;
  replaceIdentities(identities: Identity[]): Promise<void>;
}

/** Manual request to analyze a message (from the UI or a backfill). */
export interface AnalyzeRequest {
  type: "analyze";
  emailId: string;
  force?: boolean;
}

export type QueueMessage = MailEvent | AnalyzeRequest;

export interface EventSink {
  publish(events: MailEvent[]): Promise<void>;
}

/** The subset of JmapClient that sync needs; lets tests use a fake. */
export interface MailSource {
  emailState(): Promise<string>;
  emailChanges(sinceState: string, maxChanges?: number): Promise<import("../jmap/types").ChangesResponse>;
  queryEmailIdsSince(after: Date): Promise<string[]>;
  queryEmailIds(filter: Record<string, unknown>, limit: number): Promise<string[]>;
  getEmails(ids: string[]): Promise<Email[]>;
  getMailboxes(): Promise<{ state: string; list: Mailbox[] }>;
  getIdentities(): Promise<Identity[]>;
}
