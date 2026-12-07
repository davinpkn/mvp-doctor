import type { Check } from "../types";
import { secretsCheck } from "./secrets";

export const checks: Check[] = [secretsCheck];
