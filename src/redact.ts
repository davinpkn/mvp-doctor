export function redact(secret: string): string {
  const head = Array.from(secret).slice(0, 3).join("");
  return `${head}\u2026<redacted>`;
}
