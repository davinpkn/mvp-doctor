import { createFinding } from "../types";
import type { Check, CheckResult, Finding, ScanContext } from "../types";

const MIGRATIONS_DIRECTORY = "supabase/migrations";
const POLICY_FIRST = "add a policy for each operation the app uses, then enable RLS";

const QUOTED_SEGMENT = `(?:"[^"]*"|` + "`[^`]*`" + `|[A-Za-z_][A-Za-z0-9_$]*)`;
const TABLE_NAME = `${QUOTED_SEGMENT}(?:\\.${QUOTED_SEGMENT})*`;

const CREATE_TABLE = new RegExp(
  `\\bcreate\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(${TABLE_NAME})`,
  "gi",
);
const ENABLE_RLS = new RegExp(
  `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(${TABLE_NAME})\\s+enable\\s+row\\s+level\\s+security\\b`,
  "gi",
);
const DISABLE_RLS = new RegExp(
  `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(${TABLE_NAME})\\s+disable\\s+row\\s+level\\s+security\\b`,
  "gi",
);
const DROP_TABLE = new RegExp(
  `\\bdrop\\s+table\\s+(?:if\\s+exists\\s+)?(${TABLE_NAME})`,
  "gi",
);

type EventKind = "create" | "enable" | "disable" | "drop";

interface SqlSite {
  path: string;
  line: number;
  seq: number;
}

interface TableEvent extends SqlSite {
  kind: EventKind;
  table: string;
}

interface TableState {
  name: string;
  exists: boolean;
  enabled: boolean;
  create?: SqlSite;
  disable?: SqlSite;
}

function sqlFiles(ctx: ScanContext): string[] {
  return ctx
    .list(MIGRATIONS_DIRECTORY)
    .filter((path) => path.toLowerCase().endsWith(".sql"))
    .sort();
}

function stripLineComments(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const index = line.indexOf("--");
      return index === -1 ? line : line.slice(0, index);
    })
    .join("\n");
}

function stripBlockComments(text: string): string {
  let stripped = "";
  let depth = 0;
  let lineComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    const next = text.charAt(index + 1);
    if (character === "\n") {
      lineComment = false;
      stripped += character;
      continue;
    }
    if (lineComment) {
      stripped += character;
      continue;
    }
    if (depth > 0) {
      if (character === "/" && next === "*") {
        depth += 1;
        stripped += "  ";
        index += 1;
        continue;
      }
      if (character === "*" && next === "/") {
        depth -= 1;
        stripped += "  ";
        index += 1;
        continue;
      }
      stripped += " ";
      continue;
    }
    if (character === "-" && next === "-") {
      lineComment = true;
      stripped += character;
      continue;
    }
    if (character === "/" && next === "*") {
      depth = 1;
      stripped += "  ";
      index += 1;
      continue;
    }
    stripped += character;
  }
  return stripped;
}

function stripComments(text: string): string {
  return stripLineComments(stripBlockComments(text));
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function lineAt(starts: number[], index: number): number {
  let low = 0;
  let high = starts.length - 1;
  let line = 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= index) {
      line = middle + 1;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return line;
}

function normalizeTableName(raw: string): string {
  const parts: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (const character of raw) {
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else current += character;
      continue;
    }
    if (character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === ".") {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current);
  const cleaned = parts.map((part) => part.trim().toLowerCase()).filter((part) => part.length > 0);
  if (cleaned.length === 0) return raw.trim().toLowerCase();
  if (cleaned.length === 1) return `public.${cleaned[0]}`;
  return cleaned.join(".");
}

function tableEvents(path: string, text: string, startSequence: number): TableEvent[] {
  const stripped = stripComments(text);
  const starts = lineStarts(stripped);
  const located: { kind: EventKind; table: string; index: number }[] = [];
  const patterns: { kind: EventKind; pattern: RegExp }[] = [
    { kind: "create", pattern: CREATE_TABLE },
    { kind: "enable", pattern: ENABLE_RLS },
    { kind: "disable", pattern: DISABLE_RLS },
    { kind: "drop", pattern: DROP_TABLE },
  ];
  for (const { kind, pattern } of patterns) {
    for (const match of stripped.matchAll(pattern)) {
      const raw = match[1];
      if (raw === undefined) continue;
      located.push({ kind, table: normalizeTableName(raw), index: match.index ?? 0 });
    }
  }
  located.sort((left, right) => left.index - right.index);
  return located.map((event, position) => ({
    kind: event.kind,
    table: event.table,
    path,
    line: lineAt(starts, event.index),
    seq: startSequence + position,
  }));
}

function reduce(events: TableEvent[]): Map<string, TableState> {
  const tables = new Map<string, TableState>();
  for (const event of events) {
    const state = tables.get(event.table) ?? { name: event.table, exists: false, enabled: false };
    const site: SqlSite = { path: event.path, line: event.line, seq: event.seq };
    switch (event.kind) {
      case "create":
        state.exists = true;
        state.enabled = false;
        state.create = site;
        state.disable = undefined;
        break;
      case "enable":
        state.exists = true;
        state.enabled = true;
        break;
      case "disable":
        state.exists = true;
        state.enabled = false;
        state.disable = site;
        break;
      case "drop":
        state.exists = false;
        state.enabled = false;
        break;
    }
    tables.set(event.table, state);
  }
  return tables;
}

export const supabaseRlsCheck: Check = {
  id: "supabase-rls",
  title: "Supabase row level security",
  run(ctx: ScanContext): CheckResult {
    if (!ctx.exists(MIGRATIONS_DIRECTORY)) {
      return {
        findings: [],
        skipped: [{ name: "supabase-rls", reason: "no supabase/migrations directory" }],
      };
    }

    const events: TableEvent[] = [];
    let sequence = 0;
    for (const path of sqlFiles(ctx)) {
      const text = ctx.read(path);
      if (text === undefined) continue;
      const fileEvents = tableEvents(path, text, sequence);
      sequence += fileEvents.length;
      events.push(...fileEvents);
    }

    const seen = new Set<string>();
    const findings: Finding[] = [];
    for (const state of reduce(events).values()) {
      if (!state.exists || state.enabled) continue;
      const create = state.create;
      const disable = state.disable;
      const useCreate = create !== undefined && (disable === undefined || create.seq > disable.seq);
      const site = useCreate ? create : disable;
      if (site === undefined) continue;
      findings.push(
        createFinding(
          {
            check: "supabase-rls",
            code: useCreate ? "rls-not-enabled" : "rls-disabled",
            severity: "high",
            confidence: "certain",
            title: useCreate
              ? `RLS is not enabled on ${state.name}`
              : `RLS was disabled on ${state.name} and never re-enabled`,
            file: site.path,
            line: site.line,
            remediation: `${POLICY_FIRST} - e.g. alter table ${state.name} enable row level security;`,
          },
          seen,
        ),
      );
    }

    return { findings };
  },
};
