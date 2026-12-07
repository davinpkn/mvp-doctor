import type { Check } from "../types";
import { nPlusOneCheck } from "./n-plus-one";
import { privilegedClientCheck } from "./privileged";
import { supabaseRlsCheck } from "./rls";
import { secretsCheck } from "./secrets";
import { unboundedReadsCheck } from "./unbounded-reads";

export const checks: Check[] = [
  secretsCheck,
  supabaseRlsCheck,
  privilegedClientCheck,
  unboundedReadsCheck,
  nPlusOneCheck,
];
