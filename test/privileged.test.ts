import { describe, expect, test } from "bun:test";
import { runScan } from "../src/scan";
import type { Finding } from "../src/types";
import { repoRoot } from "./helpers/cli";
import { inTempDir, writeFile } from "./helpers/tmp";

const NO_AUTH = "no recognizable auth check; verify middleware";
const UNCHECKED = "auth call result is not checked";

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function serviceRoleJwt(): string {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ role: "service_role", iss: "supabase" }));
  return `${header}.${payload}.c2lnbmF0dXJlMTIzNDU2Nzg5`;
}

function privilegedFindings(findings: Finding[]): Finding[] {
  return findings.filter((finding) => finding.check === "privileged-client").sort((left, right) => left.line - right.line);
}

function lineOfText(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

async function scanFiles(files: Record<string, string>): Promise<Finding[]> {
  let captured: Finding[] = [];
  await inTempDir("privileged-case", async (directory) => {
    for (const [path, text] of Object.entries(files)) writeFile(directory, path, text);
    const result = await runScan(directory);
    captured = privilegedFindings(result.findings);
  });
  return captured;
}

const ADMIN_IMPORT = 'import { createClient } from "@supabase/supabase-js";';
const ADMIN_COPY = [
  "const supabaseAdmin = createClient(process.env.SUPABASE_URL ?? \"\", process.env.SUPABASE_SERVICE_ROLE_KEY ?? \"\");",
];

describe("criterion 19: service-role route without an auth guard", () => {
  test("criterion 19: the committed fixture reports the unguarded and the unchecked admin routes", async () => {
    const fixture = `${repoRoot}/test/fixtures/privileged`;
    const users = await Bun.file(`${fixture}/app/api/users/route.ts`).text();
    const orders = await Bun.file(`${fixture}/app/api/orders/route.ts`).text();
    const result = await runScan(fixture);
    const findings = privilegedFindings(result.findings);

    expect(findings.map((finding) => `${finding.file}:${finding.line}:${finding.title}`).sort()).toEqual(
      [
        `app/api/orders/route.ts:${lineOfText(orders, 'supabaseAdmin.from("orders")')}:${UNCHECKED}`,
        `app/api/users/route.ts:${lineOfText(users, 'supabaseAdmin.from("profiles")')}:${NO_AUTH}`,
      ].sort(),
    );
    for (const finding of findings) {
      expect(finding.severity).toBe("high");
      expect(finding.confidence).toBe("likely");
      expect(finding.check).toBe("privileged-client");
    }
    // S3: the session route reads without a limit, so filter to this check's findings.
    expect(findings.some((finding) => finding.file === "app/api/session/route.ts")).toBe(false);
  });

  test("criterion 19: every App Router HTTP method is covered with every mutation operation", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export async function GET() {",
      '  const { data } = await supabaseAdmin.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
      "",
      "export async function POST() {",
      '  const { data } = await supabaseAdmin.from("profiles").insert({ id: 1 }).select();',
      "  return Response.json(data);",
      "}",
      "",
      "export async function PUT() {",
      '  await supabaseAdmin.from("profiles").update({ id: 1 }).eq("id", 1);',
      "  return Response.json({});",
      "}",
      "",
      "export async function PATCH() {",
      '  await supabaseAdmin.from("profiles").upsert({ id: 1 });',
      "  return Response.json({});",
      "}",
      "",
      "export async function DELETE() {",
      '  await supabaseAdmin.from("profiles").delete().eq("id", 1);',
      "  return Response.json({});",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "app/api/profiles/route.ts": source });
    expect(findings).toHaveLength(5);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, 'supabaseAdmin.from("profiles").select'),
      lineOfText(source, 'supabaseAdmin.from("profiles").insert'),
      lineOfText(source, 'supabaseAdmin.from("profiles").update'),
      lineOfText(source, 'supabaseAdmin.from("profiles").upsert'),
      lineOfText(source, 'supabaseAdmin.from("profiles").delete'),
    ]);
    expect(findings.every((finding) => finding.title === NO_AUTH)).toBe(true);
  });

  test("criterion 19 (regression): exported handler aliases in route files are resolved", async () => {
    const aliasConst = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "const handler = async () => {",
      '  const { data } = await supabaseAdmin.from("alias_const").select("*").limit(1);',
      "  return Response.json(data);",
      "};",
      "",
      "export const POST = handler;",
    ].join("\n");
    const aliasFunction = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "async function handler() {",
      '  const { data } = await supabaseAdmin.from("alias_function").select("*").limit(1);',
      "  return Response.json(data);",
      "}",
      "",
      "export { handler as GET };",
    ].join("\n");
    const aliasNamed = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "const POST = async () => {",
      '  const { data } = await supabaseAdmin.from("alias_named").select("*").limit(1);',
      "  return Response.json(data);",
      "};",
      "",
      "export { POST };",
    ].join("\n");
    const inline = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export const POST = async () => {",
      '  const { data } = await supabaseAdmin.from("inline").select("*").limit(1);',
      "  return Response.json(data);",
      "};",
    ].join("\n");
    const outsideRoute = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "const handler = async () => {",
      '  const { data } = await supabaseAdmin.from("not_a_route").select("*").limit(1);',
      "  return Response.json(data);",
      "};",
      "",
      "export const POST = handler;",
    ].join("\n");

    const findings = await scanFiles({
      "app/api/alias-const/route.ts": aliasConst,
      "app/api/alias-function/route.ts": aliasFunction,
      "app/api/alias-named/route.ts": aliasNamed,
      "app/api/inline/route.ts": inline,
      "lib/handlers.ts": outsideRoute,
    });

    expect(findings.map((finding) => `${finding.file}:${finding.line}`).sort()).toEqual(
      [
        `app/api/alias-const/route.ts:${lineOfText(aliasConst, 'supabaseAdmin.from("alias_const")')}`,
        `app/api/alias-function/route.ts:${lineOfText(aliasFunction, 'supabaseAdmin.from("alias_function")')}`,
        `app/api/alias-named/route.ts:${lineOfText(aliasNamed, 'supabaseAdmin.from("alias_named")')}`,
        `app/api/inline/route.ts:${lineOfText(inline, 'supabaseAdmin.from("inline")')}`,
      ].sort(),
    );
    for (const finding of findings) {
      expect(finding.code).toBe("admin-route-no-auth");
      expect(finding.severity).toBe("high");
      expect(finding.confidence).toBe("likely");
      expect(finding.title).toBe(NO_AUTH);
      expect(finding.file).not.toBe("lib/handlers.ts");
    }
  });

  test("criterion 19: .rpc and auth.admin calls are admin usage", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export async function GET() {",
      '  const { data } = await supabaseAdmin.rpc("reset_stats");',
      "  return Response.json(data);",
      "}",
      "",
      "export async function POST() {",
      "  const { data } = await supabaseAdmin.auth.admin.listUsers();",
      "  return Response.json(data);",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "app/api/admin/route.ts": source });
    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, "supabaseAdmin.rpc"),
      lineOfText(source, "supabaseAdmin.auth.admin.listUsers"),
    ]);
  });

  test("criterion 19: clients created with SUPABASE_SERVICE_ROLE_KEY are detected through every env shape", async () => {
    const inline = serviceRoleJwt();
    const url = 'const url = process.env.SUPABASE_URL ?? "";';
    const source = [
      ADMIN_IMPORT,
      url,
      'const alpha = createClient(url, process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "");',
      "const { SUPABASE_SERVICE_ROLE_KEY } = process.env;",
      'const beta = createClient(url, SUPABASE_SERVICE_ROLE_KEY ?? "");',
      'const gamma = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");',
      `const delta = createClient(url, "${inline}");`,
      "const { SUPABASE_SERVICE_ROLE_KEY: renamedKey } = process.env;",
      'const epsilon = createClient(url, renamedKey ?? "");',
      "",
      "export async function GET() {",
      '  await alpha.from("a").select("*");',
      "  return Response.json({});",
      "}",
      "",
      "export async function POST() {",
      '  await beta.from("b").insert({});',
      "  return Response.json({});",
      "}",
      "",
      "export async function PUT() {",
      '  await gamma.from("c").update({});',
      "  return Response.json({});",
      "}",
      "",
      "export async function PATCH() {",
      '  await delta.from("d").upsert({});',
      "  return Response.json({});",
      "}",
      "",
      "export async function DELETE() {",
      '  await epsilon.from("e").delete();',
      "  return Response.json({});",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "app/api/env/route.ts": source });
    expect(findings).toHaveLength(5);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, 'alpha.from("a")'),
      lineOfText(source, 'beta.from("b")'),
      lineOfText(source, 'gamma.from("c")'),
      lineOfText(source, 'delta.from("d")'),
      lineOfText(source, 'epsilon.from("e")'),
    ]);
  });

  test("criterion 19: a Pages API default export is detected", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export default async function handler(req: Request) {",
      '  const { data } = await supabaseAdmin.from("users").select("*");',
      "  return Response.json(data);",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "pages/api/users.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].file).toBe("pages/api/users.ts");
    expect(findings[0].line).toBe(lineOfText(source, 'supabaseAdmin.from("users")'));
  });

  test("criterion 19: Hono app.get/post/put/patch/delete are detected with admin and serviceRole clients", async () => {
    const source = [
      ADMIN_IMPORT,
      'const admin = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
      'const serviceRole = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
      'const app = new Hono();',
      'app.get("/stats", async (c) => {',
      '  const { data } = await admin.rpc("stats");',
      "  return c.json(data);",
      "});",
      'app.post("/users", async (c) => {',
      '  await serviceRole.from("users").insert({});',
      "  return c.json({});",
      "});",
      'app.put("/users", async (c) => {',
      '  await serviceRole.from("users").update({});',
      "  return c.json({});",
      "});",
      'app.patch("/users", async (c) => {',
      '  await serviceRole.from("users").upsert({});',
      "  return c.json({});",
      "});",
      'app.delete("/users", async (c) => {',
      '  await serviceRole.from("users").delete();',
      "  return c.json({});",
      "});",
    ].join("\n");

    const findings = await scanFiles({ "src/hono.ts": source });
    expect(findings).toHaveLength(5);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, 'admin.rpc("stats")'),
      lineOfText(source, 'serviceRole.from("users").insert'),
      lineOfText(source, 'serviceRole.from("users").update'),
      lineOfText(source, 'serviceRole.from("users").upsert'),
      lineOfText(source, 'serviceRole.from("users").delete'),
    ]);
  });

  test("criterion 19: Express app.delete is detected", async () => {
    const source = [
      ADMIN_IMPORT,
      'import express from "express";',
      'const serviceRole = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
      "const app = express();",
      'app.delete("/admin/users/:id", async (req, res) => {',
      '  await serviceRole.from("users").delete().eq("id", req.params.id);',
      "  res.json({});",
      "});",
    ].join("\n");

    const findings = await scanFiles({ "server/index.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, 'serviceRole.from("users").delete'));
  });

  test("criterion 19: SvelteKit +server.ts exported methods are detected", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export const GET = async () => {",
      '  const { data } = await supabaseAdmin.from("users").select("*");',
      "  return Response.json(data);",
      "};",
      "",
      "export async function POST() {",
      '  await supabaseAdmin.from("users").insert({});',
      "  return new Response(null, { status: 201 });",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "src/routes/api/users/+server.ts": source });
    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, 'supabaseAdmin.from("users").select'),
      lineOfText(source, 'supabaseAdmin.from("users").insert'),
    ]);
  });

  test("criterion 19: Bun.serve fetch handler is detected", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "Bun.serve({",
      "  port: 3000,",
      "  async fetch(req) {",
      '    const { data } = await supabaseAdmin.from("profiles").select("*");',
      "    return Response.json(data);",
      "  },",
      "});",
    ].join("\n");

    const findings = await scanFiles({ "src/server.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, 'supabaseAdmin.from("profiles")'));
  });
});

describe("criterion 20: an auth guard on the bound result suppresses the finding", () => {
  test("criterion 20: getUser, getServerSession and auth guards before the admin call are clean", async () => {
    const source = [
      ADMIN_IMPORT,
      'const supabase = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_ANON_KEY ?? "");',
      'const supabaseAdmin = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
      "",
      "export async function GET() {",
      "  const { data: { user } } = await supabase.auth.getUser();",
      '  if (!user) return new Response("Unauthorized", { status: 401 });',
      '  const { data } = await supabaseAdmin.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
      "",
      "export async function POST() {",
      "  const session = await getServerSession();",
      '  if (!session) return new Response("Unauthorized", { status: 401 });',
      '  await supabaseAdmin.from("profiles").insert({});',
      "  return new Response(null, { status: 201 });",
      "}",
      "",
      "export async function PUT() {",
      "  const session = await auth();",
      '  if (!session) redirect("/login");',
      '  await supabaseAdmin.from("profiles").update({});',
      "  return new Response(null, { status: 204 });",
      "}",
      "",
      "export async function PATCH() {",
      "  const { data } = await supabase.auth.getUser();",
      "  const userId = data?.user?.id;",
      "  if (!userId) return new Response(\"Unauthorized\", { status: 401 });",
      '  await supabaseAdmin.from("profiles").upsert({ id: userId });',
      "  return new Response(null, { status: 204 });",
      "}",
      "",
      "export async function DELETE() {",
      "  const { data: { user } } = await supabase.auth.getUser();",
      '  if (user === null) return new Response("Unauthorized", { status: 401 });',
      '  await supabaseAdmin.from("profiles").delete().eq("id", user.id);',
      "  return new Response(null, { status: 204 });",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "app/api/guarded/route.ts": source });
    expect(findings).toHaveLength(0);

    // Control: the same five handlers without the guard lines are all detected, so the
    // clean result above proves the guard suppressed the finding and not a missed handler.
    const withoutGuards = source
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("if (!") && !line.trimStart().startsWith("if (user === null)"))
      .join("\n");
    const control = await scanFiles({ "app/api/guarded/route.ts": withoutGuards });
    expect(control).toHaveLength(5);
    expect(control.every((finding) => finding.title === UNCHECKED)).toBe(true);
  });

  test("criterion 20: an ignored result, a guard after the call and an unguarded binding report the unchecked text", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export async function GET() {",
      "  await getServerSession();",
      '  await supabaseAdmin.from("profiles").select("*");',
      "  return Response.json({});",
      "}",
      "",
      "export async function POST() {",
      "  const session = await auth();",
      '  await supabaseAdmin.from("profiles").insert({});',
      '  if (!session) return new Response("Unauthorized", { status: 401 });',
      "  return Response.json({});",
      "}",
      "",
      "export async function PUT() {",
      "  const { data: { user } } = await supabaseAdmin.auth.getUser();",
      '  await supabaseAdmin.from("profiles").update({});',
      "  return Response.json({});",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "app/api/unchecked/route.ts": source });
    expect(findings).toHaveLength(3);
    expect(findings.map((finding) => finding.line)).toEqual([
      lineOfText(source, 'supabaseAdmin.from("profiles").select'),
      lineOfText(source, 'supabaseAdmin.from("profiles").insert'),
      lineOfText(source, 'supabaseAdmin.from("profiles").update'),
    ]);
    expect(findings.every((finding) => finding.title === UNCHECKED)).toBe(true);
    expect(findings.every((finding) => finding.severity === "high")).toBe(true);
    expect(findings.every((finding) => finding.confidence === "likely")).toBe(true);
  });

  test("criterion 20: a handler with no auth call at all reports the missing-check text", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export async function POST() {",
      '  await supabaseAdmin.from("profiles").insert({});',
      "  return Response.json({});",
      "}",
    ].join("\n");

    const findings = await scanFiles({ "app/api/open/route.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe(NO_AUTH);
    expect(findings[0].line).toBe(lineOfText(source, 'supabaseAdmin.from("profiles")'));
  });
});

describe("criterion 21: a service-role client nobody routes to is not a finding", () => {
  test("criterion 21: lib/supabase/admin.ts alone produces no finding", async () => {
    const library = [
      ADMIN_IMPORT,
      "export const privilegedClient = createClient(",
      '  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",',
      '  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",',
      ");",
    ].join("\n");
    const findings = await scanFiles({ "lib/supabase/admin.ts": library });
    expect(findings).toHaveLength(0);
  });

  test("criterion 21 (control): a route that imports and uses it is reported", async () => {
    const library = [
      ADMIN_IMPORT,
      "export const privilegedClient = createClient(",
      '  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",',
      '  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",',
      ");",
    ].join("\n");
    const route = [
      'import { privilegedClient } from "@/lib/supabase/admin";',
      "",
      "export async function GET() {",
      '  const { data } = await privilegedClient.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
    ].join("\n");
    const findings = await scanFiles({
      "lib/supabase/admin.ts": library,
      "app/api/users/route.ts": route,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(route, 'privilegedClient.from("profiles")'));
  });

  test("criterion 21: a library that uses the client outside a route is not a finding", async () => {
    const library = [
      ADMIN_IMPORT,
      "export const privilegedClient = createClient(",
      '  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",',
      '  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",',
      ");",
    ].join("\n");
    const consumer = [
      'import { privilegedClient } from "./supabase/admin";',
      "",
      "export async function report() {",
      '  const { data } = await privilegedClient.from("profiles").select("*");',
      "  return data;",
      "}",
    ].join("\n");
    const findings = await scanFiles({
      "lib/supabase/admin.ts": library,
      "lib/report.ts": consumer,
    });
    expect(findings).toHaveLength(0);
  });

  test("criterion 19: a factory exported from an admin module is traced through the import", async () => {
    const library = [
      ADMIN_IMPORT,
      "export function createAdminClient() {",
      '  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
      "}",
    ].join("\n");
    const route = [
      'import { createAdminClient as makeAdmin } from "@/lib/supabase/admin";',
      "",
      "export default async function handler() {",
      "  const client = makeAdmin();",
      '  const { data } = await client.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
    ].join("\n");
    const findings = await scanFiles({
      "lib/supabase/admin.ts": library,
      "pages/api/users.ts": route,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(route, 'client.from("profiles")'));
  });
});

describe("privileged-client negatives", () => {
  test("criterion 19 (negative): a handler using an anon client is clean", async () => {
    const source = [
      ADMIN_IMPORT,
      'const supabase = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_ANON_KEY ?? "");',
      "",
      "export async function GET() {",
      '  const { data } = await supabase.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "app/api/public/route.ts": source });
    expect(findings).toHaveLength(0);
  });

  test("criterion 19 (negative): an exported GET outside a route file is not a route handler", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export async function GET() {",
      '  const { data } = await supabaseAdmin.from("profiles").select("*");',
      "  return Response.json(data);",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "lib/data.ts": source });
    expect(findings).toHaveLength(0);
  });

  test("criterion 19: one finding per handler at the first admin usage", async () => {
    const source = [
      ADMIN_IMPORT,
      ...ADMIN_COPY,
      "",
      "export async function GET() {",
      '  await supabaseAdmin.from("a").select("*");',
      '  await supabaseAdmin.from("b").insert({});',
      "  return Response.json({});",
      "}",
    ].join("\n");
    const findings = await scanFiles({ "app/api/two/route.ts": source });
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(lineOfText(source, 'supabaseAdmin.from("a")'));
  });

  test("criterion 19 (negative): an Express handler with a non-admin client is clean", async () => {
    const source = [
      ADMIN_IMPORT,
      'import express from "express";',
      'const db = createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_ANON_KEY ?? "");',
      "const app = express();",
      'app.get("/health", async (req, res) => {',
      '  const { data } = await db.from("health").select("*");',
      "  res.json(data);",
      "});",
    ].join("\n");
    const findings = await scanFiles({ "server/health.ts": source });
    expect(findings).toHaveLength(0);
  });
});