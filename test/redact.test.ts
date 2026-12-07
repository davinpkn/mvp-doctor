import { expect, test } from "bun:test";
import { redact } from "../src/redact";

test("redact keeps at most the first three characters plus the U+2026 marker", () => {
  expect(redact("sk-proj-AbCdEfGhIjKlMnOpQrStUvWx")).toBe("sk-\u2026<redacted>");
  expect(redact("eyJhbGciOiJIUzI1NiJ9.payload.signature")).toBe("eyJ\u2026<redacted>");
  expect(redact("-----BEGIN RSA PRIVATE KEY-----")).toBe("---\u2026<redacted>");
  expect(redact("ab")).toBe("ab\u2026<redacted>");
  expect(redact("")).toBe("\u2026<redacted>");
});

test("the marker is U+2026 followed by the literal <redacted>", () => {
  const marker = redact("longsecretvalue");
  expect(marker.codePointAt(3)).toBe(0x2026);
  expect(marker.slice(4)).toBe("<redacted>");
});

test("negative: a long secret is never fully reproduced", () => {
  const secret = "sk-live-AbCdEfGhIjKlMnOpQrStUvWx";
  const redacted = redact(secret);
  expect(redacted).not.toContain(secret);
  expect(redacted.length).toBe(3 + 1 + "<redacted>".length);
});
