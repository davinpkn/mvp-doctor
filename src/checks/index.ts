import type { Check } from "../types";
import { buildIgnoresErrorsCheck } from "./build-ignores-errors";
import { inputValidationCheck } from "./input-validation";
import { llmCostCheck } from "./llm-cost";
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
  buildIgnoresErrorsCheck,
  inputValidationCheck,
  llmCostCheck,
];
