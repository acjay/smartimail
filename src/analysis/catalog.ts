import type { ClairicField, ClefQuestion } from "./models";

/**
 * The attribute catalog. Each attribute's version is a hash of its definition,
 * so changing a question's wording yields a new version and old values stay
 * comparable. Step 3 moves this into D1 with an editor; for now it lives here.
 */

export interface DeterministicAttribute {
  id: string;
  kind: "deterministic";
  description: string;
  /** Recomputed when other messages in the thread change (e.g. I reply). */
  threadDependent: boolean;
}

export interface ClefAttribute {
  id: string;
  kind: "clef";
  description: string;
  question: ClefQuestion;
}

/** A Clef answer that must clear a threshold before an extractor runs. */
export type Gate =
  | { attribute: string; minProbability: number }
  | { attribute: string; options: string[]; minProbability: number };

export interface ClairicAttribute {
  id: string;
  kind: "clairic";
  description: string;
  gate: Gate;
  /** Field names are prefixed with `${id}.` when sent, so groups can share one call. */
  fields: Record<string, ClairicField>;
}

export type AttributeDef = DeterministicAttribute | ClefAttribute | ClairicAttribute;

export const CATALOG: AttributeDef[] = [
  // ---- Deterministic: computed from Fastmail data, no model ----
  {
    id: "is_from_me",
    kind: "deterministic",
    description: "Sent from one of my addresses. Messages from me are not sent to models.",
    threadDependent: false,
  },
  {
    id: "is_active_thread",
    kind: "deterministic",
    description: "I've sent a message in this thread within the last 30 days.",
    threadDependent: true,
  },
  {
    id: "has_been_replied_to",
    kind: "deterministic",
    description: "Fastmail marked it answered, or I sent a later message in the thread.",
    threadDependent: true,
  },
  {
    id: "has_calendar_invite",
    kind: "deterministic",
    description: "Has a text/calendar (.ics) attachment.",
    threadDependent: false,
  },
  {
    id: "is_mailing_list",
    kind: "deterministic",
    description: "Has a List-Id header.",
    threadDependent: false,
  },

  // ---- Clef: one call per message answers all of these ----
  {
    id: "attention",
    kind: "clef",
    description: "How soon this needs my personal attention. Drives the inbox triage tiers.",
    question: {
      type: "score",
      instructions: "How soon does this email need the mailbox owner's personal attention?",
      criteria: [
        "Never: no attention needed (promotions, automated notices, noise)",
        "Someday: worth a look eventually, but no action or reply is needed",
        "This week: needs an action or reply from the owner within a few days",
        "Today: needs an action or reply from the owner today",
        "Now: urgent, needs the owner's attention within the hour",
      ],
    },
  },
  {
    id: "needs_reply",
    kind: "clef",
    description: "A specific person expects a personal reply from me.",
    question: {
      type: "noul",
      instructions: "Is a specific person expecting a personal reply from the mailbox owner to this email?",
      criteria: {
        true: "A real person wrote to the owner and is waiting for the owner to answer.",
        false: "Automated messages, newsletters, notifications, or messages that ask nothing of the owner.",
      },
    },
  },
  {
    id: "is_receipt",
    kind: "clef",
    description: "Receipt or order/payment confirmation for something I bought or paid.",
    question: {
      type: "noul",
      instructions:
        "Is this email a receipt, order confirmation, or payment confirmation for a purchase or payment the mailbox owner made?",
      criteria: {
        true: "Confirms money the owner has already paid or committed, such as a receipt, order confirmation, or payment confirmation.",
        false:
          "Promotions, newsletters, shipping or delivery updates, bills or invoices that still need paying, or anything else.",
      },
    },
  },
  {
    id: "event_kind",
    kind: "clef",
    description: "Whether this is about a specific scheduled event, and what kind of message it is.",
    question: {
      type: "choice",
      instructions: "Is this email about a specific scheduled event the mailbox owner might attend, and if so, what kind of message is it?",
      criteria: {
        invitation: "An invitation or request to attend a specific event, meeting, or appointment at a specific time.",
        ticket_or_reservation: "Confirms a ticket, booking, reservation, or appointment the owner has made.",
        reminder: "A reminder about an event the owner already knows about or has already confirmed.",
        announcement: "A general announcement or newsletter listing upcoming events, not a specific invitation.",
        not_event: "Not about a scheduled event.",
      },
    },
  },
  {
    id: "is_cub_scouts",
    kind: "clef",
    description: "Cub Scouts / Scouting related.",
    question: {
      type: "noul",
      instructions:
        "Is this email related to Cub Scouts or Scouting America, for example the pack or den, meetings, campouts, dues, uniforms, fundraisers, or advancement?",
    },
  },
  {
    id: "is_home_renovation",
    kind: "clef",
    description: "About my home renovation project.",
    question: {
      type: "noul",
      instructions:
        "Is this email about the mailbox owner's home renovation project, for example contractors, architects, permits, inspections, quotes, materials, fixtures, design choices, or construction scheduling?",
      criteria: {
        false: "General home-improvement marketing or store promotions not tied to the owner's project count as no.",
      },
    },
  },
  {
    id: "is_inbound_recruiter",
    kind: "clef",
    description: "Unsolicited recruiter outreach about a job for me.",
    question: {
      type: "noul",
      instructions:
        "Is this an unsolicited message from a recruiter, talent sourcer, or hiring manager reaching out to the mailbox owner about a job opportunity?",
      criteria: {
        false:
          "Automated job alerts or job-board newsletters, conversations the owner started, or messages about other topics.",
      },
    },
  },

  // ---- Clairic: extraction, only when the gate passes ----
  {
    id: "receipt",
    kind: "clairic",
    description: "Receipt details.",
    gate: { attribute: "is_receipt", minProbability: 0.7 },
    fields: {
      merchant: { type: "text", instructions: "Business the purchase was made from or the payment was made to" },
      total: { type: "number", decimals: 2, instructions: "Total amount charged, including tax and shipping" },
      currency: {
        type: "enum",
        enum: ["USD", "CAD", "EUR", "GBP", "AUD", "JPY", "other"],
        instructions: "Currency of the total",
      },
      purchase_date: { type: "date", instructions: "Date of the purchase or payment" },
      order_number: { type: "text", instructions: "Order, confirmation, invoice, or receipt number" },
      items: { type: "list", items: "text", max_items: 20, instructions: "Names of the items or services purchased" },
      payment_last4: { type: "text", pattern: "^[0-9]{4}$", instructions: "Last four digits of the card used" },
    },
  },
  {
    id: "event",
    kind: "clairic",
    description: "Event details.",
    gate: { attribute: "event_kind", options: ["invitation", "ticket_or_reservation"], minProbability: 0.6 },
    fields: {
      title: { type: "text", instructions: "Name of the event, meeting, or appointment" },
      start: { type: "datetime", instructions: "When the event starts, including the time zone if stated" },
      end: { type: "datetime", instructions: "When the event ends, including the time zone if stated" },
      location: { type: "text", instructions: "Where the event takes place: venue, address, or video-call link" },
      organizer: { type: "text", instructions: "Person or organization hosting the event" },
      rsvp_deadline: { type: "date", instructions: "Deadline to RSVP, register, buy tickets, or respond" },
    },
  },
];

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Short content hash of an attribute's definition. */
export async function attributeVersion(def: AttributeDef): Promise<string> {
  return (await sha256Hex(JSON.stringify(def))).slice(0, 12);
}

export async function catalogVersions(catalog: AttributeDef[] = CATALOG): Promise<Map<string, string>> {
  const entries = await Promise.all(catalog.map(async (d) => [d.id, await attributeVersion(d)] as const));
  return new Map(entries);
}
