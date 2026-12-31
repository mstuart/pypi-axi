import { AxiError } from "axi-sdk-js";

export interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positionals: string[];
}

/**
 * Minimal flag parser for AXI commands.
 * Supports `--key value`, `--key=value`, and boolean `--flag`.
 * Names in `booleans` are always treated as boolean even when followed by a non-flag token.
 * Everything else is a positional.
 */
export function parseFlags(
  args: string[],
  booleans: string[] = []
): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = Object.create(null);

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }

    const body = token.slice(2);
    const eq = body.indexOf("=");
    if (eq !== -1) {
      flags[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }

    const next = args[i + 1];
    if (
      next !== undefined &&
      !next.startsWith("--") &&
      !booleans.includes(body)
    ) {
      flags[body] = next;
      i += 1;
    } else {
      flags[body] = true;
    }
  }

  return { flags, positionals };
}

/**
 * Reject any flag not in `allowed`. Called before any dependency call so an
 * unrecognized flag fails loud (VALIDATION_ERROR) instead of being silently
 * dropped and misread as scoped/filtered output.
 */
export function assertKnownFlags(
  flags: Record<string, string | boolean>,
  allowed: string[],
  commandUsage: string
): void {
  const unknown = Object.keys(flags).find((name) => !allowed.includes(name));
  if (unknown !== undefined) {
    throw new AxiError(`unknown flag --${unknown}`, "VALIDATION_ERROR", [
      `valid flags: ${allowed.map((f) => `--${f}`).join(", ") || "(none)"}`,
      commandUsage,
    ]);
  }
}

const DECIMAL_INTEGER_PATTERN = /^\+?\d+$/u;

/** Parse a `--limit` flag into a clamped positive integer. */
export function parseLimit(
  value: string | boolean | undefined,
  fallback: number,
  max: number
): number {
  if (
    typeof value !== "string" ||
    !DECIMAL_INTEGER_PATTERN.test(value.trim())
  ) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }
  return Math.min(parsed, max);
}

/** Reject surplus package names before requests are made. */
export function assertSinglePackage(
  positionals: string[],
  usage: string
): void {
  if (positionals.length > 1) {
    throw new AxiError(
      `unexpected argument "${positionals[1]}"`,
      "VALIDATION_ERROR",
      [usage]
    );
  }
}

/** A present version flag must select a non-empty version. */
export function parseVersion(
  value: string | boolean | undefined,
  usage: string
): string | undefined {
  if (value === undefined) {
    return;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AxiError("--version requires a version", "VALIDATION_ERROR", [
      usage,
    ]);
  }
  return value;
}
