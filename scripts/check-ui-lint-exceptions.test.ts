import { describe, expect, test } from "bun:test"

import {
  compareWithBaseline,
  countApplyViolations,
  countExceptions,
} from "./check-ui-lint-exceptions"

const strictRules = {
  "shadcn/no-arbitrary-values": ["error", { allow: ["w-[3px]"] }],
  "shadcn/no-inline-styles": "error",
  "shadcn/no-raw-colors": "error",
  "shadcn/no-restyle": [
    "error",
    {
      allow: ["layout"],
      contracts: [
        { pattern: "^Button$", allow: ["layout", "gap-2", "p-0"] },
        { pattern: "^Card$", allow: ["layout"] },
      ],
    },
  ],
  "shadcn/no-unknown-classes": "error",
  "shadcn/require-static-classes": "error",
}

const zero = {
  overrideFiles: 0,
  contractAllowances: 0,
  arbitraryValueAllowances: 0,
  weakenedRules: 0,
  disableComments: 0,
  applyArbitraryValues: 0,
  applyRawColors: 0,
}

describe("countExceptions", () => {
  test("counts every kind of shadcn exception", () => {
    const config = {
      rules: { ...strictRules, "shadcn/no-raw-colors": "warn" },
      overrides: [
        {
          files: ["src/chart.tsx", "src/video/**"],
          rules: { "shadcn/no-inline-styles": "off" },
        },
        { files: ["src/server/**"], rules: { "eslint/no-console": "off" } },
      ],
    }
    const sources = [
      "// oxlint-disable-next-line shadcn/no-inline-styles -- canvas size\n",
      "/* eslint-disable shadcn/no-raw-colors */ // oxlint-disable-line no-console\n",
    ]

    const stylesheets = [".card { @apply rounded-[2rem] text-gray-500; }"]

    expect(countExceptions(config, sources, stylesheets)).toEqual({
      overrideFiles: 2,
      contractAllowances: 2,
      arbitraryValueAllowances: 1,
      weakenedRules: 1,
      disableComments: 2,
      applyArbitraryValues: 1,
      applyRawColors: 1,
    })
  })

  test("treats a missing core rule as weakened", () => {
    expect(countExceptions({ rules: {} }, []).weakenedRules).toBe(6)
  })
})

describe("countApplyViolations", () => {
  test("accepts theme tokens, opacity modifiers and CSS variables", () => {
    const css = `
      body { @apply bg-background text-foreground/80 max-w-(--breakpoint-xl); }
      .link { @apply text-white/10 hover:underline md:px-4; }
    `
    expect(countApplyViolations([css])).toEqual({
      applyArbitraryValues: 0,
      applyRawColors: 0,
    })
  })

  test("counts arbitrary values and raw colors behind variants and markers", () => {
    const css = `
      .card {
        @apply rounded-[2rem] text-gray-500 hover:bg-slate-950/50 !border-red-500;
        @apply [&>svg]:size-4 bg-[#fff] shadow-[0_1px_rgb(0,0,0)];
      }
    `
    expect(countApplyViolations([css])).toEqual({
      applyArbitraryValues: 4,
      applyRawColors: 4,
    })
  })

  test("ignores classes outside @apply and in comments", () => {
    const css = `/* @apply text-gray-500; */ .x { color: red; } .p-\\[3px\\] { padding: 3px; }`
    expect(countApplyViolations([css])).toEqual({
      applyArbitraryValues: 0,
      applyRawColors: 0,
    })
  })
})

describe("compareWithBaseline", () => {
  test("passes when counts match the baseline", () => {
    expect(compareWithBaseline(zero, zero)).toEqual([])
  })

  test("reports growth and asks to lower a stale baseline", () => {
    const problems = compareWithBaseline(
      { ...zero, overrideFiles: 1 },
      { ...zero, arbitraryValueAllowances: 2 }
    )

    expect(problems).toEqual([
      "overrideFiles grew to 1 (baseline 0). Fix the code instead of adding an exception.",
      "arbitraryValueAllowances dropped to 0. Lower its baseline in scripts/check-ui-lint-exceptions.ts.",
    ])
  })
})
