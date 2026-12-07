import {
  CAP_CORE,
  CAP_MAIL,
  CAP_SUBMISSION,
  EMAIL_BODY_PROPERTIES,
  EMAIL_METADATA_PROPERTIES,
  THREAD_EMAIL_PROPERTIES,
  type ChangesResponse,
  type Email,
  type EmailWithBody,
  type Identity,
  type Invocation,
  type JmapSession,
  type Mailbox,
} from "./types";

export const FASTMAIL_SESSION_URL = "https://api.fastmail.com/jmap/session";

/** A JMAP method-level error, e.g. type "cannotCalculateChanges". */
export class JmapMethodError extends Error {
  constructor(
    readonly method: string,
    readonly type: string,
    readonly description?: string,
  ) {
    super(`${method} failed: ${type}${description ? ` (${description})` : ""}`);
    this.name = "JmapMethodError";
  }
}

export class JmapHttpError extends Error {
  /** JMAP request-level error type from the problem-details body, if any. */
  readonly type: string | undefined;

  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`JMAP HTTP ${status}: ${body.slice(0, 500)}`);
    this.name = "JmapHttpError";
    try {
      const parsed = JSON.parse(body) as { type?: unknown };
      this.type = typeof parsed.type === "string" ? parsed.type : undefined;
    } catch {
      this.type = undefined;
    }
  }
}

/** True when the token isn't allowed to use a capability or method. */
export function isPermissionError(err: unknown): boolean {
  if (err instanceof JmapHttpError) {
    return err.status === 403 || err.type === "urn:ietf:params:jmap:error:unknownCapability";
  }
  if (err instanceof JmapMethodError) {
    return ["forbidden", "accountNotSupportedByMethod", "unknownMethod"].includes(err.type);
  }
  return false;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface JmapClientOptions {
  token: string;
  sessionUrl?: string;
  fetch?: FetchFn;
  /** Max ids per Email/get call. */
  getChunkSize?: number;
}

export class JmapClient {
  private readonly token: string;
  private readonly sessionUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly getChunkSize: number;
  private sessionPromise?: Promise<JmapSession>;

  constructor(opts: JmapClientOptions) {
    this.token = opts.token;
    this.sessionUrl = opts.sessionUrl ?? FASTMAIL_SESSION_URL;
    // Wrap so Workers' global fetch is never called with a foreign `this`.
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.getChunkSize = opts.getChunkSize ?? 100;
  }

  session(): Promise<JmapSession> {
    this.sessionPromise ??= this.loadSession().catch((err) => {
      this.sessionPromise = undefined;
      throw err;
    });
    return this.sessionPromise;
  }

  private async loadSession(): Promise<JmapSession> {
    const res = await this.fetchFn(this.sessionUrl, { headers: this.headers() });
    if (!res.ok) throw new JmapHttpError(res.status, await res.text());
    return (await res.json()) as JmapSession;
  }

  async accountId(): Promise<string> {
    const session = await this.session();
    const id = session.primaryAccounts[CAP_MAIL];
    if (!id) throw new Error("JMAP session has no primary mail account");
    return id;
  }

  /** Sends a batch of method calls and returns the raw responses. */
  async request(calls: Invocation[], using: string[] = [CAP_CORE, CAP_MAIL]): Promise<Invocation[]> {
    const session = await this.session();
    const res = await this.fetchFn(session.apiUrl, {
      method: "POST",
      headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ using, methodCalls: calls }),
    });
    if (!res.ok) throw new JmapHttpError(res.status, await res.text());
    const body = (await res.json()) as { methodResponses: Invocation[] };
    return body.methodResponses;
  }

  /** Calls a single method; throws JmapMethodError if the server returns an error. */
  async call<T>(method: string, args: Record<string, unknown>, using?: string[]): Promise<T> {
    const accountId = await this.accountId();
    const [response] = await this.request([[method, { accountId, ...args }, "0"]], using);
    if (!response) throw new Error(`${method}: empty response`);
    const [name, result] = response;
    if (name === "error") {
      throw new JmapMethodError(method, String(result.type), result.description as string | undefined);
    }
    return result as T;
  }

  /** Current Email state string, without fetching any emails. */
  async emailState(): Promise<string> {
    const res = await this.call<{ state: string }>("Email/get", { ids: [], properties: ["id"] });
    return res.state;
  }

  async emailChanges(sinceState: string, maxChanges = 256): Promise<ChangesResponse> {
    return this.call<ChangesResponse>("Email/changes", { sinceState, maxChanges });
  }

  /** One page of email ids matching `filter`, newest first. */
  async queryEmailIds(filter: Record<string, unknown>, limit: number): Promise<string[]> {
    const res = await this.call<{ ids: string[] }>("Email/query", {
      filter,
      sort: [{ property: "receivedAt", isAscending: false }],
      limit,
    });
    return res.ids;
  }

  /** Ids of emails received at or after `after`, newest first. */
  async queryEmailIdsSince(after: Date, pageSize = 256): Promise<string[]> {
    const ids: string[] = [];
    for (let position = 0; ; position += pageSize) {
      const res = await this.call<{ ids: string[] }>("Email/query", {
        filter: { after: after.toISOString() },
        sort: [{ property: "receivedAt", isAscending: false }],
        position,
        limit: pageSize,
      });
      ids.push(...res.ids);
      if (res.ids.length < pageSize) return ids;
    }
  }

  /** Fetches email metadata. Ids that no longer exist are silently skipped. */
  async getEmails(ids: string[]): Promise<Email[]> {
    const out: Email[] = [];
    for (let i = 0; i < ids.length; i += this.getChunkSize) {
      const res = await this.call<{ list: Email[] }>("Email/get", {
        ids: ids.slice(i, i + this.getChunkSize),
        properties: EMAIL_METADATA_PROPERTIES,
      });
      out.push(...res.list);
    }
    return out;
  }

  /** One email with its text/HTML body values (each capped at maxBodyBytes). */
  async getEmailWithBody(id: string, maxBodyBytes = 64_000): Promise<EmailWithBody | null> {
    const res = await this.call<{ list: EmailWithBody[] }>("Email/get", {
      ids: [id],
      properties: EMAIL_BODY_PROPERTIES,
      fetchTextBodyValues: true,
      fetchHTMLBodyValues: true,
      maxBodyValueBytes: maxBodyBytes,
    });
    return res.list[0] ?? null;
  }

  /** Every email in a thread, with just enough properties for participation checks. */
  async getThreadEmails(threadId: string): Promise<Email[]> {
    const accountId = await this.accountId();
    const responses = await this.request([
      ["Thread/get", { accountId, ids: [threadId] }, "t"],
      [
        "Email/get",
        {
          accountId,
          "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" },
          properties: THREAD_EMAIL_PROPERTIES,
        },
        "e",
      ],
    ]);
    const emailResponse = responses.find(([, , id]) => id === "e");
    if (!emailResponse || emailResponse[0] === "error") {
      const err = emailResponse?.[1] ?? responses[0]?.[1] ?? {};
      throw new JmapMethodError("Thread/get", String(err.type ?? "unknown"));
    }
    return (emailResponse[1] as { list: Email[] }).list;
  }

  async getMailboxes(): Promise<{ state: string; list: Mailbox[] }> {
    return this.call("Mailbox/get", { ids: null });
  }

  async getIdentities(): Promise<Identity[]> {
    const res = await this.call<{ list: Identity[] }>(
      "Identity/get",
      { ids: null },
      [CAP_CORE, CAP_MAIL, CAP_SUBMISSION],
    );
    return res.list;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}` };
  }
}
