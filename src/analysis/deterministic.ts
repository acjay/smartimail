import type { Email, EmailWithBody } from "../jmap/types";

const ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface DeterministicResult {
  id: string;
  value: boolean;
  evidence: string;
}

export function isFrom(email: Pick<Email, "from">, owners: Set<string>): boolean {
  return (email.from ?? []).some((a) => owners.has(a.email.toLowerCase()));
}

const isDraft = (e: Email) => Boolean(e.keywords?.$draft);

/** Attributes that depend on the rest of the thread (recomputed when it changes). */
export function threadAttributes(
  target: Email,
  thread: Email[],
  owners: Set<string>,
  now: Date,
): DeterministicResult[] {
  const mine = thread.filter((e) => e.id !== target.id && !isDraft(e) && isFrom(e, owners));
  const targetAt = Date.parse(target.receivedAt);

  const recentMine = mine
    .filter((e) => now.getTime() - Date.parse(e.receivedAt) <= ACTIVE_WINDOW_MS)
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  const laterMine = mine.filter((e) => Date.parse(e.receivedAt) > targetAt);
  const answered = Boolean(target.keywords?.$answered);

  return [
    {
      id: "is_active_thread",
      value: recentMine.length > 0,
      evidence: recentMine.length
        ? `I sent ${recentMine.length} message(s) in this thread in the last 30 days, latest ${recentMine[0]!.receivedAt}`
        : `No messages from me in this thread in the last 30 days (${thread.length} message(s) in thread)`,
    },
    {
      id: "has_been_replied_to",
      value: answered || laterMine.length > 0,
      evidence: answered
        ? "Fastmail marked this message as answered"
        : laterMine.length
          ? `I sent a later message in the thread at ${laterMine[0]!.receivedAt}`
          : "Not answered and no later message from me in the thread",
    },
  ];
}

/** Attributes of the message itself. */
export function messageAttributes(email: EmailWithBody, owners: Set<string>): DeterministicResult[] {
  const fromMe = isFrom(email, owners);
  const invites = (email.attachments ?? []).filter(
    (a) => a.type === "text/calendar" || /\.ics$/i.test(a.name ?? ""),
  );
  const listId = email["header:List-Id:asText"]?.trim();
  return [
    {
      id: "is_from_me",
      value: fromMe,
      evidence: fromMe ? `From ${email.from?.[0]?.email}, one of my addresses` : "Not from one of my addresses",
    },
    {
      id: "has_calendar_invite",
      value: invites.length > 0,
      evidence: invites.length ? `Attachment: ${invites.map((a) => a.name ?? a.type).join(", ")}` : "No calendar attachment",
    },
    {
      id: "is_mailing_list",
      value: Boolean(listId),
      evidence: listId ? `List-Id: ${listId}` : "No List-Id header",
    },
  ];
}
