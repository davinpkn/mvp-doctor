export class ConfigNotFoundError extends Error {
  readonly configPath: string;

  constructor(configPath: string) {
    super(`config not found: ${configPath}`);
    this.name = "ConfigNotFoundError";
    this.configPath = configPath;
  }
}

export interface LoadedConfig {
  path: string | undefined;
}

export async function loadConfig(configPath: string | undefined): Promise<LoadedConfig> {
  if (configPath === undefined) return { path: undefined };
  try {
    await Bun.file(configPath).stat();
  } catch {
    throw new ConfigNotFoundError(configPath);
  }
  return { path: configPath };
}
