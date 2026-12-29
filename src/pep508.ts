const DIRECT_REFERENCE_MARKER_PATTERN = /(?<=[ \t]);/u;
const PARENTHESIZED_SPECIFIER_PATTERN = /^\((?<specifier>.*)\)$/u;
const REQUIREMENT_PATTERN =
  /^(?<name>[A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?<specifier>.*)$/u;

export interface ParsedRequirement {
  marker?: string;
  name: string;
  specifier?: string;
}

/**
 * Best-effort parser for PEP 508 requirement strings, as found in PyPI's
 * `requires_dist` and in `requirements.txt` / `pyproject.toml` dependency
 * lists. This is not a full PEP 508 grammar — just enough to split a
 * dependency name, version specifier, and environment marker for display.
 *
 * Handles both the current unparenthesized form (`foo<4,>=2; extra == "x"`)
 * and the legacy PyPI form with a parenthesized specifier (`foo (>=1.0)`).
 */
export function parseRequirement(raw: string): ParsedRequirement {
  const entry = raw.trim();
  const match = entry.match(REQUIREMENT_PATTERN);
  const rawSpecifier = match?.groups?.specifier ?? entry;
  // Whitespace terminates a direct-reference URL. Its own semicolons are data.
  const markerStart = rawSpecifier.startsWith("@")
    ? rawSpecifier.search(DIRECT_REFERENCE_MARKER_PATTERN)
    : rawSpecifier.indexOf(";");
  const requirement =
    markerStart === -1 ? rawSpecifier : rawSpecifier.slice(0, markerStart);
  const name = match?.groups?.name ?? requirement.trim();

  let specifier = match ? requirement.trim() : "";
  const parenMatch = specifier.match(PARENTHESIZED_SPECIFIER_PATTERN);
  if (parenMatch) {
    specifier = parenMatch[1].trim();
  }

  const marker =
    markerStart === -1 ? undefined : rawSpecifier.slice(markerStart + 1).trim();

  const result: ParsedRequirement = { name };
  if (specifier) {
    result.specifier = specifier;
  }
  if (marker) {
    result.marker = marker;
  }
  return result;
}
