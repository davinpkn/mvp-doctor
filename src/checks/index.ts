import type { Check } from "../types";
import { privilegedClientCheck } from "./privileged";
import { supabaseRlsCheck } from "./rls";
import { secretsCheck } from "./secrets";

export const checks: Check[] = [secretsCheck, supabaseRlsCheck, privilegedClientCheck];
