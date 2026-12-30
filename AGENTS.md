# AGENTS.md

Rules for anyone, human or agent, changing this repository.

## Dependencies

```
cli → server → discord / orca / platform → domain
```

- Imports go one way, along the arrows.
- `src/domain` imports no other layer, no discord.js and no `node:` module, and uses no `NodeJS.*` type or `process`.
  If it needs a setting, it defines only the shape it reads.
- `src/discord`, `src/orca` and `src/platform` do not import each other. `src/server` connects them.
- `src/cli` may import `src/discord` and `src/platform` directly, for commands that do not start the server.
- Keep runtime-dependent code (files, child processes, environment variables, signals) at the edges: `src/platform`,
  `src/orca` and `src/cli`. Prefer standard types to `NodeJS.*` types there too.

## Style

- Use `type`, not `interface`, unless there is a clear reason for `interface`.
- Use no `unknown` and no `any`, written or implicit. Map to a named type with `as`: the library's own type, or a small
  one of your own. `JSON.parse` returns `any`, so always map its result.
- Avoid catch-all types such as a `JsonValue` too: they say as little as `unknown`. Write the actual shape of the data,
  for example one response type per command, with the fields that may be missing marked as optional.
- `as` checks nothing. Keep the runtime checks on data from outside, even where the type makes them look redundant.
- The variable of a `catch` clause is `unknown` by the compiler's rule: do not annotate it, narrow it with `instanceof`.
- Do not repeat enumerated string literals in code: define them in one `as const` object `X`, not an `enum`, and derive
  `type X = (typeof X)[keyof typeof X]`. Fixtures of outside data in tests keep the raw strings, to catch a wrong value.
- A promise that is not awaited and can fail needs a `.catch` that handles the failure. Use `void` only when it is known
  that a failure cannot happen or cannot matter, and say why in a comment.
- Do not combine a `for` statement with a prefix increment (`++i`). Prefer `for...of` or array methods.

## Checks

`npm run typecheck`, `npm run lint`, `npm test` and `npm run build` must all pass.

`npm run lint` enforces most of the rules above (`eslint.config.js`). When a rule here changes, change it there too. Fix a
violation rather than disabling the rule; if `eslint-disable` is unavoidable, say why in the same comment.
