export const repoRoot = `${import.meta.dir}/../..`;
export const binPath = `${repoRoot}/bin/mvp-doctor`;

export interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function runCli(
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): CliRun {
  const proc = Bun.spawnSync([process.execPath, "run", binPath, ...args], {
    cwd: options.cwd ?? repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    ...(options.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}
