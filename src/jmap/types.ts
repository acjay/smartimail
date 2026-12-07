// Minimal JMAP types (RFC 8620 core, RFC 8621 mail) for what Smartimail uses.

export const CAP_CORE = "urn:ietf:params:jmap:core";
export const CAP_MAIL = "urn:ietf:params:jmap:mail";
export const CAP_SUBMISSION = "urn:ietf:params:jmap:submission";

export type Invocation = [name: string, args: Record<string, unknown>, callId: string];

export interface JmapSession {
  apiUrl: string;
  primaryAccounts: Record<string, string>;
  capabilities: Record<string, unknown>;
  state: string;
}

export interface EmailAddress {
  name: string | null;
  email: string;
}

export interface Email {
  id: string;
  threadId: string;
  mailboxIds: Record<string, true>;
  keywords: Record<string, true>;
  receivedAt: string;
  sentAt?: string | null;
  messageId?: string[] | null;
  from?: EmailAddress[] | null;
  to?: EmailAddress[] | null;
  cc?: EmailAddress[] | null;
  subject?: string | null;
  preview?: string;
  hasAttachment?: boolean;
  size?: number;
  "header:List-Id:asText"?: string | null;
}

export interface EmailBodyPart {
  partId: string | null;
  blobId: string | null;
  type: string;
  name?: string | null;
  size?: number;
}

/** An Email fetched with body values, for analysis. */
export interface EmailWithBody extends Email {
  textBody?: EmailBodyPart[];
  htmlBody?: EmailBodyPart[];
  attachments?: EmailBodyPart[];
  bodyValues?: Record<string, { value: string; isTruncated?: boolean }>;
}

export interface Mailbox {
  id: string;
  name: string;
  parentId: string | null;
  role: string | null;
  sortOrder: number;
  totalEmails?: number;
  unreadEmails?: number;
}

export interface Identity {
  id: string;
  name: string;
  email: string;
}

export interface ChangesResponse {
  oldState: string;
  newState: string;
  hasMoreChanges: boolean;
  created: string[];
  updated: string[];
  destroyed: string[];
}

export const EMAIL_METADATA_PROPERTIES = [
  "id",
  "threadId",
  "mailboxIds",
  "keywords",
  "receivedAt",
  "sentAt",
  "messageId",
  "from",
  "to",
  "cc",
  "subject",
  "preview",
  "hasAttachment",
  "size",
  "header:List-Id:asText",
] as const;

export const EMAIL_BODY_PROPERTIES = [
  ...EMAIL_METADATA_PROPERTIES,
  "textBody",
  "htmlBody",
  "attachments",
  "bodyValues",
] as const;

/** Enough of each thread message to reason about participation. */
export const THREAD_EMAIL_PROPERTIES = ["id", "threadId", "from", "receivedAt", "keywords", "mailboxIds"] as const;
