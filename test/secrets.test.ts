import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import { inTempDir, writeFile } from "./helpers/tmp";

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function fakeJwt(payload: Record<string, unknown>): string {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const signature = "c2lnbmF0dXJlMTIzNDU2Nzg5MGFiY2RlZg";
  return `${header}.${body}.${signature}`;
}

const openai = `sk-proj-${"A".repeat(24)}`;
const anthropic = `sk-ant-${"A".repeat(24)}`;
const awsAccess = `AKIA${"A".repeat(16)}`;
const awsSecret = "A".repeat(40);
const github = `ghp_${"A".repeat(36)}`;
const githubPat = `github_pat_${"A".repeat(24)}`;
const stripe = `sk_live_${"A".repeat(24)}`;
const google = `AIza${"A".repeat(35)}`;
const privateKey = "-----BEGIN RSA PRIVATE KEY-----";
const serviceRoleJwt = fakeJwt({ role: "service_role", iss: "supabase" });
const anonJwt = fakeJwt({ role: "anon", iss: "supabase" });
const authenticatedJwt = fakeJwt({ role: "authenticated", iss: "supabase" });

describe("criterion 16: secret patterns", () => {
  test("criterion 16: detects OpenAI, Anthropic, AWS, GitHub, Stripe, Google, private key and service_role JWT", async () => {
    await inTempDir("patterns", async (directory) => {
      const lines = [
        `export const openai = "${openai}";`,
        `export const anthropic = "${anthropic}";`,
        `export const awsAccess = "${awsAccess}";`,
        `AWS_SECRET_ACCESS_KEY = "${awsSecret}"`,
        `export const github = "${github}";`,
        `export const githubPat = "${githubPat}";`,
        `export const stripe = "${stripe}";`,
        `export const google = "${google}";`,
        `const privateKey = \`${privateKey}\`;`,
        `export const supabase = "${serviceRoleJwt}";`,
      ];
      writeFile(directory, "src/keys.ts", `${lines.join("\n")}\n`);
      const result = await runScan(directory);
      const codes = result.findings.map((finding) => finding.code).sort();
      expect(codes).toEqual([
        "anthropic-key",
        "aws-access-key",
        "aws-secret-key",
        "github-pat",
        "github-token",
        "google-api-key",
        "openai-key",
        "private-key",
        "stripe-secret-key",
        "supabase-service-role-key",
      ]);
      expect(result.findings.every((finding) => finding.check === "secrets")).toBe(true);
      expect(result.findings.every((finding) => finding.severity === "critical")).toBe(true);
      expect(result.findings.every((finding) => finding.confidence === "certain")).toBe(true);
      expect(result.findings.every((finding) => finding.file === "src/keys.ts")).toBe(true);
      for (const finding of result.findings) {
        expect(Number.isInteger(finding.line)).toBe(true);
        expect(finding.line).toBeGreaterThanOrEqual(1);
        expect(finding.line).toBeLessThanOrEqual(lines.length);
        expect(finding.evidence).toBeDefined();
      }
      const openaiFinding = result.findings.find((finding) => finding.code === "openai-key");
      expect(openaiFinding?.line).toBe(1);
      expect(openaiFinding?.evidence).toBe("sk-\u2026<redacted>");
      const jwtFinding = result.findings.find((finding) => finding.code === "supabase-service-role-key");
      expect(jwtFinding?.severity).toBe("critical");
      expect(jwtFinding?.line).toBe(10);
      expect(jwtFinding?.evidence).toBe("eyJ\u2026<redacted>");
      for (const finding of result.findings) {
        expect(finding.evidence).not.toContain(openai);
        expect(finding.evidence).not.toContain(awsSecret);
        expect(finding.evidence).not.toContain(serviceRoleJwt);
      }
    });
  });

  test("criterion 16 (negative): an anon Supabase JWT is not reported", async () => {
    await inTempDir("anon-jwt", async (directory) => {
      writeFile(directory, "src/keys.ts", `export const anon = "${anonJwt}";\n`);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
    });
  });

  test("criterion 16 (negative): an authenticated Supabase JWT is not reported", async () => {
    await inTempDir("auth-jwt", async (directory) => {
      writeFile(directory, "src/keys.ts", `export const session = "${authenticatedJwt}";\n`);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
    });
  });

  test("criterion 16 (negative): placeholder values containing your-, example, test, fake, dummy or <...> are not reported", async () => {
    await inTempDir("placeholders", async (directory) => {
      const placeholders = [
        `sk-proj-your-key-here-${"A".repeat(20)}`,
        `sk-proj-example-${"A".repeat(20)}`,
        `sk-proj-test-${"A".repeat(20)}`,
        `sk-proj-fake-${"A".repeat(20)}`,
        `sk-proj-dummy-${"A".repeat(20)}`,
        "sk-proj-<your-key-here>",
        "AKIAIOSFODNN7EXAMPLE",
      ];
      const lines = placeholders.map((value, index) => `export const key${index} = "${value}";`);
      writeFile(directory, "src/placeholders.ts", `${lines.join("\n")}\n`);
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
    });
  });

  test("criterion 16 (control): a real key next to placeholders is still reported", async () => {
    await inTempDir("placeholder-control", async (directory) => {
      const lines = [
        `export const fake = "sk-proj-test-${"A".repeat(20)}";`,
        `export const real = "${openai}";`,
      ];
      writeFile(directory, "src/keys.ts", `${lines.join("\n")}\n`);
      const result = await runScan(directory);
      expect(result.findings.map((finding) => finding.code)).toEqual(["openai-key"]);
      expect(result.findings[0].line).toBe(2);
    });
  });

  test("criterion 16 (negative): a short sk- value is not a key", async () => {
    await inTempDir("short-key", async (directory) => {
      writeFile(directory, "src/keys.ts", 'export const key = "sk-proj-short";\n');
      const result = await runScan(directory);
      expect(result.findings).toHaveLength(0);
    });
  });
});
