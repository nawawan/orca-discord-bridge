import { builtinModules } from "node:module";
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

// The rules below enforce AGENTS.md. Change the two together.

const AGENTS_SYNTAX = [
  { selector: "TSUnknownKeyword", message: "Use a named type instead of `unknown` (AGENTS.md, Style)." },
  {
    // The loop's own init, test and update; an increment in the loop body is not matched.
    selector: [
      "ForStatement > UpdateExpression[prefix=true][operator='++']",
      "ForStatement > :matches(SequenceExpression, BinaryExpression, LogicalExpression) UpdateExpression[prefix=true][operator='++']",
    ].join(", "),
    message: "Do not combine `for` with `++i`. Prefer `for...of` or array methods (AGENTS.md, Style).",
  },
];

const anyPackage = { regex: "^[^.]", message: "src/domain imports no package and no Node.js module (AGENTS.md, Dependencies)." };
const RUNTIME_MESSAGE = "Keep runtime-dependent code in src/platform, src/orca and src/cli (AGENTS.md, Dependencies).";
const nodeModules = { regex: `^(?:node:|(?:${builtinModules.join("|")})$)`, message: RUNTIME_MESSAGE };

/**
 * What one layer must not import: other layers by name, and other modules by pattern.
 * Without `runtime`, it must not use `process` or a `NodeJS.*` type either.
 */
function layer(name, { layers, modules = [], runtime = false }) {
  const forbidden = [
    {
      regex: `^(?:\\.{1,2}/)*\\.\\./(?:src/)?(?:${layers.join("|")})/`,
      message: `src/${name} must not import src/{${layers.join(",")}} (AGENTS.md, Dependencies).`,
    },
    ...modules,
  ];
  return {
    files: [`src/${name}/**/*.ts`],
    rules: {
      "no-restricted-imports": ["error", { patterns: forbidden }],
      // no-restricted-imports does not see `import("x")`, neither as an expression nor as a type.
      "no-restricted-syntax": [
        "error",
        ...AGENTS_SYNTAX,
        ...forbidden.map(({ regex, message }) => {
          const source = `[source.value=/${regex.replaceAll("/", "\\/")}/]`;
          return { selector: `ImportExpression${source}, TSImportType${source}`, message };
        }),
        ...(runtime ? [] : [{ selector: "TSQualifiedName[left.name='NodeJS']", message: RUNTIME_MESSAGE }]),
      ],
      "no-restricted-globals": [
        "error",
        { globals: runtime ? [] : [{ name: "process", message: RUNTIME_MESSAGE }], checkGlobalObject: true },
      ],
    },
  };
}

export default defineConfig(
  globalIgnores(["dist/"]),
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    files: ["**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],
      "no-restricted-syntax": ["error", ...AGENTS_SYNTAX],
    },
  },
  // A fake of an async function stays `async` without awaiting anything, so that a throw in it is a rejection.
  { files: ["test/**/*.ts"], rules: { "@typescript-eslint/require-await": "off" } },
  // cli → server → discord / orca / platform → domain
  layer("domain", { layers: ["cli", "server", "discord", "orca", "platform"], modules: [anyPackage] }),
  layer("discord", { layers: ["cli", "server", "orca", "platform"], modules: [nodeModules] }),
  layer("orca", { layers: ["cli", "server", "discord", "platform"], runtime: true }),
  layer("platform", { layers: ["cli", "server", "discord", "orca"], runtime: true }),
  layer("server", { layers: ["cli"], modules: [nodeModules] }),
  layer("cli", { layers: ["orca"], runtime: true }),
);
