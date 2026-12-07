import { describe, expect, it } from "vitest";
import { bodyText, htmlToText, renderForModels, stripQuotedReply } from "../src/analysis/text";
import type { EmailWithBody } from "../src/jmap/types";

describe("htmlToText", () => {
  it("drops styles/scripts, keeps block breaks, decodes entities", () => {
    const html = `<html><head><style>p{color:red}</style></head><body>
      <p>Hi&nbsp;Alan,</p><p>Your total is &#36;42.18 &amp; ships soon.</p><script>x()</script>
      <table><tr><td>Item</td><td>Price</td></tr></table></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain("Hi Alan,\nYour total is $42.18 & ships soon.");
    expect(text).toContain("Item Price");
    expect(text).not.toContain("color:red");
    expect(text).not.toContain("x()");
  });
});

describe("stripQuotedReply", () => {
  it("cuts at 'On … wrote:' including two-line Gmail style", () => {
    expect(stripQuotedReply("Sounds good!\n\nOn Mon, Dec 1, 2026 at 9:00 AM Bob <b@x.com>\nwrote:\n> earlier")).toBe("Sounds good!");
    expect(stripQuotedReply("Yes.\nOn Dec 1, Bob wrote:\n> hi")).toBe("Yes.");
  });
  it("cuts at Outlook headers and drops > lines", () => {
    expect(stripQuotedReply("Thanks\n-----Original Message-----\nFrom: x")).toBe("Thanks");
    expect(stripQuotedReply("Thanks\nFrom: Bob\nSent: Monday\nTo: me")).toBe("Thanks");
    expect(stripQuotedReply("a\n> quoted\nb")).toBe("a\nb");
  });
});

const base: EmailWithBody = {
  id: "e1",
  threadId: "t1",
  mailboxIds: {},
  keywords: {},
  receivedAt: "2026-12-07T10:00:00Z",
  from: [{ name: "Home Depot", email: "receipts@homedepot.com" }],
  to: [{ name: null, email: "me@example.com" }],
  subject: "Your receipt",
};

describe("bodyText", () => {
  it("prefers a substantial text/plain part", () => {
    const text = "x".repeat(300);
    expect(
      bodyText({ ...base, textBody: [{ partId: "1", blobId: null, type: "text/plain" }], bodyValues: { "1": { value: text } } }),
    ).toBe(text);
  });
  it("falls back to HTML when text/plain is a stub", () => {
    const email: EmailWithBody = {
      ...base,
      textBody: [{ partId: "1", blobId: null, type: "text/plain" }],
      htmlBody: [{ partId: "2", blobId: null, type: "text/html" }],
      bodyValues: { "1": { value: "View in browser" }, "2": { value: "<p>Order total: $42.18</p><p>Thanks for shopping</p>" } },
    };
    expect(bodyText(email)).toBe("Order total: $42.18\nThanks for shopping");
  });
});

describe("renderForModels", () => {
  it("renders a header block and structured state", () => {
    const r = renderForModels(
      { ...base, attachments: [{ partId: "3", blobId: "b", type: "application/pdf", name: "receipt.pdf" }] },
      { ownerAddresses: ["me@example.com"], threadMessageCount: 1, ownerHasReplied: false },
    );
    expect(r.text).toMatch(/^From: Home Depot <receipts@homedepot.com>\nTo: me@example.com\nDate: .*\nSubject: Your receipt\nAttachments: receipt.pdf \(application\/pdf\)/);
    expect(r.json).toMatchObject({ mailbox_owner: { addresses: ["me@example.com"] }, email: { subject: "Your receipt" } });
  });
  it("truncates long bodies", () => {
    const email = { ...base, textBody: [{ partId: "1", blobId: null, type: "text/plain" }], bodyValues: { "1": { value: "y".repeat(500) } } };
    const r = renderForModels(email, { ownerAddresses: [], threadMessageCount: 1, ownerHasReplied: false, maxBodyChars: 100 });
    expect(r.text).toContain("[…truncated]");
  });
});
