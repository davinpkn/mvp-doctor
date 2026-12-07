import type { EnvTracking } from "./types";

export async function readEnvTracking(root: string): Promise<EnvTracking> {
  try {
    const proc = Bun.spawn(["git", "--no-optional-locks", "-C", root, "ls-files", "--error-unmatch", "--", ".env"], { stdout: "ignore", stderr: "ignore", timeout: 2000 });
    const code = await proc.exited;
    if (code === 0) return { status: "tracked" };
    if (code === 1) return { status: "untracked" };
    if (code === 128) return { status: "unknown", reason: "target is not a git repository" };
    return { status: "unknown", reason: `git ls-files exited with code ${code}` };
  } catch {
    return { status: "unknown", reason: "git is not installed or the command timed out" };
  }
}
