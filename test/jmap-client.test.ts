import { describe, expect, it } from "vitest";
import { JmapClient, JmapMethodError } from "../src/jmap/client";

const SESSION = {
  apiUrl: "https://api.example/jmap/api/",
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acct1" },
  capabilities: {},
  state: "s0",
};

function fakeFetch(handler: (body: any) => unknown) {
  const requests: any[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/session")) {
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
      return Response.json(SESSION);
    }
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    return Response.json({ methodResponses: handler(body) });
  };
  return { fn, requests };
}

describe("JmapClient", () => {
  it("injects accountId and returns method results", async () => {
    const { fn, requests } = fakeFetch((body) => [["Email/get", { state: "e42", list: [] }, "0"]]);
    const client = new JmapClient({ token: "tok", sessionUrl: "https://api.example/jmap/session", fetch: fn });
    expect(await client.emailState()).toBe("e42");
    expect(requests[0].methodCalls[0][1].accountId).toBe("acct1");
  });

  it("throws JmapMethodError on method errors", async () => {
    const { fn } = fakeFetch(() => [["error", { type: "cannotCalculateChanges" }, "0"]]);
    const client = new JmapClient({ token: "tok", sessionUrl: "https://api.example/jmap/session", fetch: fn });
    const err = await client.emailChanges("old").catch((e) => e);
    expect(err).toBeInstanceOf(JmapMethodError);
    expect(err.type).toBe("cannotCalculateChanges");
  });

  it("pages Email/query until a short page", async () => {
    const { fn, requests } = fakeFetch((body) => {
      const { position } = body.methodCalls[0][1];
      const ids = position === 0 ? ["a", "b"] : ["c"];
      return [["Email/query", { ids }, "0"]];
    });
    const client = new JmapClient({ token: "tok", sessionUrl: "https://api.example/jmap/session", fetch: fn });
    expect(await client.queryEmailIdsSince(new Date("2026-01-01"), 2)).toEqual(["a", "b", "c"]);
    expect(requests).toHaveLength(2);
  });

  it("chunks Email/get", async () => {
    const { fn, requests } = fakeFetch((body) => {
      const ids: string[] = body.methodCalls[0][1].ids;
      return [["Email/get", { list: ids.map((id) => ({ id })) }, "0"]];
    });
    const client = new JmapClient({ token: "tok", sessionUrl: "https://api.example/jmap/session", fetch: fn, getChunkSize: 2 });
    const emails = await client.getEmails(["1", "2", "3"]);
    expect(emails.map((e) => e.id)).toEqual(["1", "2", "3"]);
    expect(requests).toHaveLength(2);
  });
});
