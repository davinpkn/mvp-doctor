import { describe, expect, test } from "bun:test";
import { parseReport, runCli, withTempDir, write } from "./helpers";

const POLICY_FIRST = "add a policy for each operation the app uses, then enable RLS";

function rlsFindings(report: ReturnType<typeof parseReport>) {
  return report.findings.filter((finding) => finding.check === "supabase-rls");
}

function privilegedFindings(report: ReturnType<typeof parseReport>) {
  return report.findings.filter((finding) => finding.check === "privileged-client");
}

function migration(directory: string, name: string, content: string): void {
  write(directory, `supabase/migrations/${name}`, content);
}

const ADMIN_MODULE = [
  'import { createClient } from "@supabase/supabase-js";',
  "",
  "export const supabaseAdmin = createClient(",
  '  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",',
  '  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",',
  ");",
  "",
].join("\n");

const AUTH_MODULE = [
  "export async function getUser(): Promise<{ id: string } | null> {",
  "  return null;",
  "}",
  "",
].join("\n");

function expectPolicyFirst(remediation: string): void {
  expect(remediation).toContain(POLICY_FIRST);
  expect(remediation.indexOf(POLICY_FIRST)).toBeLessThan(remediation.indexOf("enable row level security"));
}

describe("criterion 17 - RLS final state in filename order", () => {
  test("criterion 17: a table created without RLS is high at the create line and the policy step comes before the enable statement", async () => {
    await withTempDir("criterion-17-create", async (directory) => {
      migration(directory, "20240101000000_init.sql", "create table public.widgets (\n  id uuid primary key\n);\n");
      const findings = rlsFindings(parseReport(runCli([directory, "--json"])));
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe("high");
      expect(findings[0]?.file).toBe("supabase/migrations/20240101000000_init.sql");
      expect(findings[0]?.line).toBe(1);
      expectPolicyFirst(findings[0]?.remediation ?? "");
    });
  });

  test("criterion 17: a disable that is never re-enabled is high at the last disable line", async () => {
    await withTempDir("criterion-17-disable", async (directory) => {
      migration(
        directory,
        "20240101000000_init.sql",
        [
          "create table public.widgets (id uuid primary key);",
          "alter table public.widgets enable row level security;",
          "alter table public.widgets disable row level security;",
          "",
        ].join("\n"),
      );
      const findings = rlsFindings(parseReport(runCli([directory, "--json"])));
      expect(findings).toHaveLength(1);
      expect(findings[0]?.code).toBe("rls-disabled");
      expect(findings[0]?.line).toBe(3);
      expectPolicyFirst(findings[0]?.remediation ?? "");
    });
  });

  test("criterion 17 (negative): an enable after the disable, even in a later migration file, leaves no finding", async () => {
    await withTempDir("criterion-17-reenabled", async (directory) => {
      migration(
        directory,
        "20240101000000_init.sql",
        [
          "create table public.widgets (id uuid primary key);",
          "alter table public.widgets enable row level security;",
          "alter table public.widgets disable row level security;",
          "",
        ].join("\n"),
      );
      migration(
        directory,
        "20240201000000_fix.sql",
        ["alter table only public.widgets enable row level security;", ""].join("\n"),
      );
      expect(rlsFindings(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });

  test("criterion 17 (negative): a dropped table that is not re-created leaves no finding", async () => {
    await withTempDir("criterion-17-dropped", async (directory) => {
      migration(
        directory,
        "20240101000000_init.sql",
        ["create table public.widgets (id uuid primary key);", "drop table public.widgets;", ""].join("\n"),
      );
      expect(rlsFindings(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });

  test("criterion 17: a table dropped and re-created without RLS is high at the re-create line", async () => {
    await withTempDir("criterion-17-recreated", async (directory) => {
      migration(
        directory,
        "20240101000000_init.sql",
        [
          "create table public.widgets (id uuid primary key);",
          "drop table public.widgets;",
          "create table public.widgets (id uuid primary key);",
          "",
        ].join("\n"),
      );
      const findings = rlsFindings(parseReport(runCli([directory, "--json"])));
      expect(findings).toHaveLength(1);
      expect(findings[0]?.line).toBe(3);
      expectPolicyFirst(findings[0]?.remediation ?? "");
    });
  });
});

describe("criterion 18 - no migrations directory is Not verified", () => {
  test("criterion 18: no supabase/migrations lists supabase-rls under Not verified with the exact reason and emits no RLS finding", async () => {
    await withTempDir("criterion-18", async (directory) => {
      write(directory, "src/index.ts", "export const ok = true;\n");
      const report = parseReport(runCli([directory, "--json"]));
      expect(report.skippedChecks).toContainEqual({
        name: "supabase-rls",
        reason: "no supabase/migrations directory",
      });
      expect(rlsFindings(report)).toEqual([]);
      expect(runCli([directory]).stdout).toContain("- supabase-rls: no supabase/migrations directory");
    });
  });

  test("criterion 18 (negative): a compliant migration is checked, not listed as Not verified", async () => {
    await withTempDir("criterion-18-ok", async (directory) => {
      migration(
        directory,
        "20240101000000_init.sql",
        [
          "create table public.widgets (id uuid primary key);",
          "alter table public.widgets enable row level security;",
          "",
        ].join("\n"),
      );
      const report = parseReport(runCli([directory, "--json"]));
      expect(report.skippedChecks.some((entry) => entry.name === "supabase-rls")).toBe(false);
      expect(rlsFindings(report)).toEqual([]);
    });
  });
});

describe("criterion 19 - every service-role route shape without a guard", () => {
  test("criterion 19: GET, POST, PUT, PATCH and DELETE with select, insert, update, upsert, delete and rpc are all high and likely", async () => {
    await withTempDir("criterion-19", async (directory) => {
      write(directory, "lib/admin.ts", ADMIN_MODULE);
      write(
        directory,
        "app/api/read/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function GET() {",
          '  const { data } = await supabaseAdmin.from("rows").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/write/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function POST() {",
          '  const { data } = await supabaseAdmin.from("rows").insert({});',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/replace/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function PUT() {",
          '  const { data } = await supabaseAdmin.from("rows").update({}).eq("id", 1);',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/patch/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function PATCH() {",
          '  const { data } = await supabaseAdmin.from("rows").upsert({});',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/remove/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function DELETE() {",
          '  const { data } = await supabaseAdmin.from("rows").delete().eq("id", 1);',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/call/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function POST() {",
          '  const { data } = await supabaseAdmin.rpc("reset");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/named-admin/route.ts",
        [
          'import { createClient } from "@supabase/supabase-js";',
          'const admin = createClient("https://example.supabase.co", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
          "export async function GET() {",
          '  const { data } = await admin.from("rows").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/named-service/route.ts",
        [
          'import { createClient } from "@supabase/supabase-js";',
          'const serviceRole = createClient("https://example.supabase.co", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "");',
          "export async function GET() {",
          '  const { data } = await serviceRole.from("rows").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "lib/elevated.ts",
        [
          'import { createClient } from "@supabase/supabase-js";',
          "export const elevated = createClient(",
          '  process.env.SUPABASE_URL ?? "",',
          '  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",',
          ");",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/elevated/route.ts",
        [
          'import { elevated } from "../../../lib/elevated";',
          "export async function POST() {",
          '  const { data } = await elevated.from("rows").insert({});',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "pages/api/orders.ts",
        [
          'import { supabaseAdmin } from "../../lib/admin";',
          "export default async function handler(req: Request, res: Response) {",
          '  const { data } = await supabaseAdmin.from("orders").select("*");',
          "  return res.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "src/hono.ts",
        [
          'import { Hono } from "hono";',
          'import { supabaseAdmin } from "../lib/admin";',
          "const app = new Hono();",
          'app.get("/users", async (c) => {',
          '  const { data } = await supabaseAdmin.from("users").select("*");',
          "  return c.json(data);",
          "});",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "src/express.ts",
        [
          'import express from "express";',
          'import { supabaseAdmin } from "../lib/admin";',
          "const router = express.Router();",
          'router.post("/users", async (req, res) => {',
          '  const { data } = await supabaseAdmin.from("users").insert({});',
          "  return res.json(data);",
          "});",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "src/routes/users/+server.ts",
        [
          'import { supabaseAdmin } from "../../lib/admin";',
          "export async function GET() {",
          '  const { data } = await supabaseAdmin.from("users").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "src/bun.ts",
        [
          'import { supabaseAdmin } from "../lib/admin";',
          "Bun.serve({",
          "  async fetch(request) {",
          '    const { data } = await supabaseAdmin.from("rows").delete().eq("id", 1);',
          "    return Response.json(data);",
          "  },",
          "});",
          "",
        ].join("\n"),
      );

      const findings = privilegedFindings(parseReport(runCli([directory, "--json"])));
      const expectedFiles = [
        "app/api/call/route.ts",
        "app/api/elevated/route.ts",
        "app/api/named-admin/route.ts",
        "app/api/named-service/route.ts",
        "app/api/patch/route.ts",
        "app/api/read/route.ts",
        "app/api/remove/route.ts",
        "app/api/replace/route.ts",
        "app/api/write/route.ts",
        "pages/api/orders.ts",
        "src/bun.ts",
        "src/express.ts",
        "src/hono.ts",
        "src/routes/users/+server.ts",
      ].sort();
      expect(findings.map((finding) => finding.file).sort()).toEqual(expectedFiles);
      for (const finding of findings) {
        expect(finding.severity).toBe("high");
        expect(finding.confidence).toBe("likely");
        expect(finding.title).toBe("no recognizable auth check; verify middleware");
      }
    });
  });
});

describe("criterion 20 - an auth call only counts when its result is checked", () => {
  test("criterion 20: getUser, getServerSession and auth guards before the service-role call suppress the finding", async () => {
    await withTempDir("criterion-20-guarded", async (directory) => {
      write(directory, "lib/admin.ts", ADMIN_MODULE);
      write(directory, "lib/auth.ts", AUTH_MODULE);
      write(
        directory,
        "app/api/get-user/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          'import { getUser } from "../../../lib/auth";',
          "export async function GET() {",
          "  const { data: { user } } = await getUser();",
          '  if (!user) return new Response("Unauthorized", { status: 401 });',
          '  const { data } = await supabaseAdmin.from("profiles").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/session/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          'import { getServerSession } from "next-auth";',
          "export async function GET() {",
          "  const session = await getServerSession();",
          '  if (!session) return new Response("Unauthorized", { status: 401 });',
          '  const { data } = await supabaseAdmin.from("profiles").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/auth/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          'import { auth } from "../../../lib/auth";',
          "export async function GET() {",
          "  const session = await auth();",
          '  if (!session?.user) return new Response("Unauthorized", { status: 401 });',
          '  const { data } = await supabaseAdmin.from("profiles").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      expect(privilegedFindings(parseReport(runCli([directory, "--json"])))).toEqual([]);
    });
  });

  test("criterion 20: an ignored result, a guard after the call or only the call reports auth call result is not checked", async () => {
    await withTempDir("criterion-20-unchecked", async (directory) => {
      write(directory, "lib/admin.ts", ADMIN_MODULE);
      write(directory, "lib/auth.ts", AUTH_MODULE);
      write(
        directory,
        "app/api/ignored/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          'import { getUser } from "../../../lib/auth";',
          "export async function GET() {",
          "  await getUser();",
          '  const { data } = await supabaseAdmin.from("profiles").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/after/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          'import { getUser } from "../../../lib/auth";',
          "export async function GET() {",
          "  const user = await getUser();",
          '  const { data } = await supabaseAdmin.from("profiles").select("*");',
          '  if (!user) return new Response("Unauthorized", { status: 401 });',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      write(
        directory,
        "app/api/only-call/route.ts",
        [
          'import { supabaseAdmin } from "../../../lib/admin";',
          "export async function GET() {",
          "  await supabase.auth.getUser();",
          '  const { data } = await supabaseAdmin.from("profiles").select("*");',
          "  return Response.json(data);",
          "}",
          "",
        ].join("\n"),
      );
      const findings = privilegedFindings(parseReport(runCli([directory, "--json"])));
      expect(findings.map((finding) => finding.file).sort()).toEqual([
        "app/api/after/route.ts",
        "app/api/ignored/route.ts",
        "app/api/only-call/route.ts",
      ]);
      for (const finding of findings) {
        expect(finding.severity).toBe("high");
        expect(finding.confidence).toBe("likely");
        expect(finding.title).toBe("auth call result is not checked");
      }
    });
  });
});

describe("criterion 21 - an admin client no route imports", () => {
  test("criterion 21: a service-role client created in lib/supabase/admin.ts with no route handler is not reported", async () => {
    await withTempDir("criterion-21", async (directory) => {
      write(directory, "lib/supabase/admin.ts", ADMIN_MODULE);
      write(
        directory,
        "src/helper.ts",
        ['import { supabaseAdmin } from "../lib/supabase/admin";', 'export const label = typeof supabaseAdmin;', ""].join(
          "\n",
        ),
      );
      const report = parseReport(runCli([directory, "--json"]));
      expect(privilegedFindings(report)).toEqual([]);
    });
  });
});
