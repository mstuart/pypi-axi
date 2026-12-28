import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeName } from "./format.js";
import { parseRequirement } from "./pep508.js";

const LINE_PATTERN = /\r?\n/u;
const REQUIREMENT_COMMENT_PATTERN = /(?:^|\s+)#.*$/u;
const STRING_OR_COMMENT_PATTERN =
  /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"""|'''(?:'(?!'')|[^'])*'''|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|#[^\r\n]*/gu;
const NON_NEWLINE_PATTERN = /[^\r\n]/gu;
const TOML_TABLE_PATTERN = /^[ \t]*\[[^\r\n]*\][ \t]*\r?$/gmu;
const PROJECT_NAME_PATTERN = /^(?:project|"project"|'project')$/u;
const PROJECT_DEPENDENCIES_PATTERN =
  /^\s*dependencies\s*=\s*\[(?<entries>(?:"[^"]*"|'[^']*'|[^\]"'])*)\]/mu;
const POETRY_DEPENDENCIES_PATTERN =
  /\[tool\.poetry\.dependencies\](?<entries>[\s\S]*?)(?:\n\[|$)/u;
const POETRY_ENTRY_PATTERN =
  /^(?<name>[A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?<value>.+)$/u;
const QUOTED_STRING_PATTERN =
  /"(?<doubleQuoted>[^"]*)"|'(?<singleQuoted>[^']*)'/gu;
const SETUP_REQUIREMENTS_PATTERN =
  /install_requires\s*=\s*\[(?<entries>(?:"[^"]*"|'[^']*'|[^\]"'])*)\]/u;
const STRING_VALUE_PATTERN =
  /^"(?<doubleQuoted>[^"]*)"|^'(?<singleQuoted>[^']*)'/u;

export interface DeclaredDependency {
  name: string;
  spec?: string;
}

export interface LocalProject {
  dependencies: DeclaredDependency[];
  source: "requirements.txt" | "pyproject.toml" | "setup.py";
}

/**
 * Detect and parse the current directory's Python dependency manifest.
 * Checks requirements.txt, pyproject.toml, and setup.py, in that order.
 * These are hand-rolled, best-effort extractions (regex over the raw text),
 * not full TOML/AST parsers — good enough to answer "what does this project
 * declare" without adding a parsing dependency.
 */
export function readLocalProject(
  dir: string = process.cwd()
): LocalProject | null {
  const requirementsPath = join(dir, "requirements.txt");
  if (existsSync(requirementsPath)) {
    return {
      dependencies: parseRequirementsTxt(
        readFileSync(requirementsPath, "utf8")
      ),
      source: "requirements.txt",
    };
  }

  const pyprojectPath = join(dir, "pyproject.toml");
  if (existsSync(pyprojectPath)) {
    return {
      dependencies: parsePyprojectToml(readFileSync(pyprojectPath, "utf8")),
      source: "pyproject.toml",
    };
  }

  const setupPath = join(dir, "setup.py");
  if (existsSync(setupPath)) {
    return {
      dependencies: parseSetupPy(readFileSync(setupPath, "utf8")),
      source: "setup.py",
    };
  }

  return null;
}

function toDeclared(entry: string): DeclaredDependency {
  const parsed = parseRequirement(entry);
  return parsed.specifier
    ? { name: parsed.name, spec: parsed.specifier }
    : { name: parsed.name };
}

function parseRequirementsTxt(text: string): DeclaredDependency[] {
  const deps: DeclaredDependency[] = [];
  let pending = "";
  const finishLine = (rawLine: string) => {
    const line = rawLine.replace(REQUIREMENT_COMMENT_PATTERN, "").trim();
    if (line.endsWith("\\")) {
      pending += `${line.slice(0, -1).trimEnd()} `;
      return;
    }
    const requirement = `${pending}${line}`.replace(/\s+--\S+/gu, "").trim();
    pending = "";
    if (!requirement || requirement.startsWith("-")) {
      return; // skip -r/-e/--flag lines
    }
    deps.push(toDeclared(requirement));
  };
  for (const rawLine of text.split(LINE_PATTERN)) {
    finishLine(rawLine);
  }
  if (pending) {
    const requirement = pending.replace(/\s+--\S+/gu, "").trim();
    if (requirement && !requirement.startsWith("-")) {
      deps.push(toDeclared(requirement));
    }
  }
  return dedupe(deps);
}

function parsePyprojectToml(text: string): DeclaredDependency[] {
  const deps: DeclaredDependency[] = [];

  // PEP 621: [project] dependencies = ["foo>=1.0", "bar"]
  const source = withoutComments(text);
  const projectText = projectTableContents(source);
  for (const entry of extractTomlStringArray(projectText)) {
    deps.push(toDeclared(entry));
  }

  // Poetry: [tool.poetry.dependencies]\nfoo = "^1.0"
  for (const dep of extractPoetryDependencies(source)) {
    deps.push(dep);
  }

  return dedupe(deps);
}

function withoutComments(text: string): string {
  return text.replace(STRING_OR_COMMENT_PATTERN, (token) =>
    token.startsWith("#")
      ? token.replace(NON_NEWLINE_PATTERN, (character) =>
          " ".repeat(character.length)
        )
      : token
  );
}

function projectTableContents(text: string): string {
  // Mask string contents while retaining offsets and newlines for table discovery.
  const masked = text.replace(STRING_OR_COMMENT_PATTERN, (token) =>
    token.replace(NON_NEWLINE_PATTERN, (character) =>
      " ".repeat(character.length)
    )
  );
  const tables = [...masked.matchAll(TOML_TABLE_PATTERN)];
  for (const [index, table] of tables.entries()) {
    const header = text
      .slice(table.index, table.index + table[0].length)
      .trim();
    if (PROJECT_NAME_PATTERN.test(header.slice(1, -1).trim())) {
      return text.slice(
        table.index + table[0].length,
        tables[index + 1]?.index
      );
    }
  }
  return "";
}

function extractTomlStringArray(text: string): string[] {
  const match = text.match(PROJECT_DEPENDENCIES_PATTERN);
  if (!match) {
    return [];
  }
  return extractQuotedStrings(match[1]);
}

function extractPoetryDependencies(text: string): DeclaredDependency[] {
  const match = text.match(POETRY_DEPENDENCIES_PATTERN);
  if (!match) {
    return [];
  }

  const deps: DeclaredDependency[] = [];
  for (const rawLine of match[1].split(LINE_PATTERN)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const kv = line.match(POETRY_ENTRY_PATTERN);
    if (!kv) {
      continue;
    }
    const [, name, rawValue] = kv;
    if (name.toLowerCase() === "python") {
      continue; // interpreter constraint, not a dependency
    }

    const stringMatch = rawValue.trim().match(STRING_VALUE_PATTERN);
    const spec = stringMatch?.[1] ?? stringMatch?.[2] ?? "";
    deps.push(spec.length > 0 ? { name, spec } : { name });
  }
  return deps;
}

function parseSetupPy(text: string): DeclaredDependency[] {
  const match = withoutComments(text).match(SETUP_REQUIREMENTS_PATTERN);
  if (!match) {
    return [];
  }
  return dedupe(extractQuotedStrings(match[1]).map(toDeclared));
}

function extractQuotedStrings(body: string): string[] {
  const items: string[] = [];
  for (const match of body.matchAll(QUOTED_STRING_PATTERN)) {
    items.push(match[1] ?? match[2] ?? "");
  }
  return items.filter((item) => item.length > 0);
}

function dedupe(deps: DeclaredDependency[]): DeclaredDependency[] {
  const seen = new Map<string, DeclaredDependency>();
  for (const dep of deps) {
    const key = normalizeName(dep.name);
    if (!seen.has(key)) {
      seen.set(key, dep);
    }
  }
  return [...seen.values()];
}
