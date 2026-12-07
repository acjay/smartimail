import type { EmailWithBody } from "../jmap/types";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  zwnj: "",
  zwj: "",
  shy: "",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

/** Good-enough HTML → text for classification: keeps block structure and link text. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|head|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote|section|article)>/gi, "\n")
      .replace(/<(td|th)[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Drops quoted history from replies: "On … wrote:" and everything after,
 * Outlook-style "-----Original Message-----" / "From: … Sent: …" headers,
 * and ">"-prefixed lines.
 */
export function stripQuotedReply(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1] ?? "";
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^On .{0,200}wrote:\s*$/i.test(line)) break;
    if (/^On .{0,200}$/i.test(line) && /wrote:\s*$/i.test(next)) break;
    if (/^From:\s/i.test(line) && /^(Sent|Date):\s/i.test(next)) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

export function bodyText(email: EmailWithBody): string {
  const values = email.bodyValues ?? {};
  const join = (parts: EmailWithBody["textBody"]) =>
    (parts ?? [])
      .map((p) => (p.partId ? values[p.partId]?.value ?? "" : ""))
      .filter(Boolean)
      .join("\n\n");

  const text = join(email.textBody);
  // Some senders put a stub in text/plain ("view this email in your browser").
  if (text.trim().length >= 200) return text;
  const htmlParts = (email.htmlBody ?? []).filter((p) => p.type === "text/html");
  const html = htmlParts.length ? htmlToText(join(htmlParts)) : "";
  return html.length > text.length ? html : text;
}

export interface MessageForModels {
  /** Plain-text rendering, used as Clairic's state (answers are spans of it). */
  text: string;
  /** Structured rendering, used as Clef's state. */
  json: Record<string, unknown>;
}

const fmtAddr = (a: { name: string | null; email: string }) => (a.name ? `${a.name} <${a.email}>` : a.email);

export function renderForModels(
  email: EmailWithBody,
  opts: { ownerAddresses: string[]; threadMessageCount: number; ownerHasReplied: boolean; maxBodyChars?: number },
): MessageForModels {
  const maxBody = opts.maxBodyChars ?? 8_000;
  let body = stripQuotedReply(bodyText(email));
  if (body.length > maxBody) body = `${body.slice(0, maxBody)}\n[…truncated]`;

  const attachments = (email.attachments ?? [])
    .map((a) => `${a.name ?? "(unnamed)"} (${a.type})`)
    .slice(0, 20);
  const from = (email.from ?? []).map(fmtAddr).join(", ");
  const to = (email.to ?? []).map(fmtAddr).join(", ");
  const cc = (email.cc ?? []).map(fmtAddr).join(", ");
  const listId = email["header:List-Id:asText"]?.trim() || null;

  const header = [
    `From: ${from}`,
    `To: ${to}`,
    cc && `Cc: ${cc}`,
    `Date: ${email.sentAt ?? email.receivedAt}`,
    `Subject: ${email.subject ?? ""}`,
    listId && `List-Id: ${listId}`,
    attachments.length && `Attachments: ${attachments.join("; ")}`,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    text: `${header}\n\n${body}`,
    json: {
      mailbox_owner: {
        description: "The person whose mailbox this is. Questions about 'the mailbox owner' refer to them.",
        addresses: opts.ownerAddresses,
      },
      email: {
        from,
        to,
        cc: cc || undefined,
        date: email.sentAt ?? email.receivedAt,
        subject: email.subject ?? "",
        mailing_list_id: listId ?? undefined,
        attachments: attachments.length ? attachments : undefined,
        body,
      },
      thread: {
        message_count: opts.threadMessageCount,
        mailbox_owner_has_replied: opts.ownerHasReplied,
      },
    },
  };
}
