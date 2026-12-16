// Fails when the shadcn lint exceptions grow. The counts may only go down.
// When you remove an exception, lower the matching baseline number.
// See AGENTS.md, UI lint policy.

import * as BunRuntime from "@effect/platform-bun/BunRuntime"
import { Cause, Console, Effect, Record } from "effect"

interface ExceptionCounts {
  /** File globs in overrides that change a shadcn/* rule. */
  readonly overrideFiles: number
  /** no-restyle allow entries other than "layout", top level and contracts. */
  readonly contractAllowances: number
  /** Values allowed by shadcn/no-arbitrary-values. */
  readonly arbitraryValueAllowances: number
  /** Core shadcn rules that are not set to "error". */
  readonly weakenedRules: number
  /** Inline oxlint or eslint disable comments for shadcn/* rules. */
  readonly disableComments: number
  /** Classes with `[...]` inside CSS `@apply`, which the lint rules cannot see. */
  readonly applyArbitraryValues: number
  /** Raw palette or literal colors inside CSS `@apply`, such as `text-gray-500`. */
  readonly applyRawColors: number
}

const baseline: ExceptionCounts = {
  overrideFiles: 0,
  contractAllowances: 0,
  arbitraryValueAllowances: 0,
  weakenedRules: 0,
  disableComments: 0,
  applyArbitraryValues: 0,
  applyRawColors: 0,
}

const configPath = ".oxlintrc.json"
const sourceGlob = "{apps,packages}/*/src/**/*.{ts,tsx}"
const stylesheetGlob = "{apps,packages}/*/src/**/*.css"

const coreRules = [
  "shadcn/no-arbitrary-values",
  "shadcn/no-inline-styles",
  "shadcn/no-raw-colors",
  "shadcn/no-restyle",
  "shadcn/no-unknown-classes",
  "shadcn/require-static-classes",
]

type JsonObject = Record.ReadonlyRecord<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function objects(value: unknown): ReadonlyArray<JsonObject> {
  return Array.isArray(value)
    ? value.filter((item): item is JsonObject => isObject(item))
    : []
}

function strings(value: unknown): ReadonlyArray<string> {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
}

function ruleOptions(entry: unknown): JsonObject {
  const options: unknown = Array.isArray(entry) ? entry[1] : undefined
  return isObject(options) ? options : {}
}

function severity(entry: unknown): unknown {
  return Array.isArray(entry) ? entry[0] : entry
}

function extraAllowances(policy: JsonObject): number {
  return strings(policy["allow"]).filter((entry) => entry !== "layout").length
}

const disableComment =
  /(?:oxlint|eslint)-disable(?:-next-line|-line)?\b[^\n]*\bshadcn\//gu

const palette =
  "slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose"
const colorPrefix =
  "(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow|divide(?:-[xy])?)"
const rawColor = new RegExp(
  `^${colorPrefix}-(?:(?:${palette})-\\d{2,3}(?:/|$)|\\[(?:#|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\\())`,
  "u"
)

/** Drops variants such as `hover:` or `[&>svg]:` and the `!` and `-` markers. */
function utilityOf(token: string): string {
  let depth = 0
  let start = 0
  for (let index = 0; index < token.length; index++) {
    const char = token[index]
    if (char === "[" || char === "(") depth++
    else if (char === "]" || char === ")") depth--
    else if (char === ":" && depth === 0) start = index + 1
  }
  return token
    .slice(start)
    .replace(/^!/u, "")
    .replace(/!$/u, "")
    .replace(/^-/u, "")
}

export function countApplyViolations(
  stylesheets: ReadonlyArray<string>
): Pick<ExceptionCounts, "applyArbitraryValues" | "applyRawColors"> {
  let applyArbitraryValues = 0
  let applyRawColors = 0
  for (const css of stylesheets) {
    const code = css.replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    for (const match of code.matchAll(/@apply\s+([^;{}]+)/gu)) {
      for (const token of (match[1] ?? "").trim().split(/\s+/u)) {
        if (token.includes("[")) applyArbitraryValues++
        if (rawColor.test(utilityOf(token))) applyRawColors++
      }
    }
  }
  return { applyArbitraryValues, applyRawColors }
}

export function countExceptions(
  config: unknown,
  sources: ReadonlyArray<string>,
  stylesheets: ReadonlyArray<string> = []
): ExceptionCounts {
  const root = isObject(config) ? config : {}
  const rules = isObject(root["rules"]) ? root["rules"] : {}
  const restyle = ruleOptions(rules["shadcn/no-restyle"])
  return {
    overrideFiles: objects(root["overrides"])
      .filter((override) =>
        Record.keys(isObject(override["rules"]) ? override["rules"] : {}).some(
          (rule) => rule.startsWith("shadcn/")
        )
      )
      .reduce(
        (total, override) => total + strings(override["files"]).length,
        0
      ),
    contractAllowances: objects(restyle["contracts"]).reduce(
      (total, contract) => total + extraAllowances(contract),
      extraAllowances(restyle)
    ),
    arbitraryValueAllowances: strings(
      ruleOptions(rules["shadcn/no-arbitrary-values"])["allow"]
    ).length,
    weakenedRules: coreRules.filter((rule) => severity(rules[rule]) !== "error")
      .length,
    disableComments: sources.reduce(
      (total, source) => total + (source.match(disableComment)?.length ?? 0),
      0
    ),
    ...countApplyViolations(stylesheets),
  }
}

export function compareWithBaseline(
  counts: ExceptionCounts,
  limits: ExceptionCounts
): ReadonlyArray<string> {
  return Record.keys(limits)
    .filter((key) => Record.has(baseline, key))
    .flatMap((key) => {
      if (counts[key] > limits[key]) {
        return [
          `${key} grew to ${String(counts[key])} (baseline ${String(limits[key])}). Fix the code instead of adding an exception.`,
        ]
      }
      if (counts[key] < limits[key]) {
        return [
          `${key} dropped to ${String(counts[key])}. Lower its baseline in scripts/check-ui-lint-exceptions.ts.`,
        ]
      }
      return []
    })
}

const readText = (path: string) =>
  Effect.tryPromise({
    try: () => Bun.file(path).text(),
    catch: (cause) => new Cause.UnknownError(cause, `Cannot read ${path}`),
  })

if (import.meta.main) {
  BunRuntime.runMain(
    Effect.gen(function* () {
      const configText = yield* readText(configPath)
      const config: unknown = Bun.JSONC.parse(configText)
      const read = (glob: string) =>
        Effect.forEach(
          [...new Bun.Glob(glob).scanSync(".")].filter(
            (path) => !path.includes("node_modules")
          ),
          readText,
          { concurrency: 16 }
        )
      const sources = yield* read(sourceGlob)
      const stylesheets = yield* read(stylesheetGlob)
      const problems = compareWithBaseline(
        countExceptions(config, sources, stylesheets),
        baseline
      )
      for (const problem of problems)
        yield* Console.error(`UI lint exceptions: ${problem}`)
      if (problems.length > 0) process.exitCode = 1
    })
  )
}
