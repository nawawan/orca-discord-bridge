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
- Avoid `unknown` and `any` where a concrete type can be named: use the library's own type, or define a small one and
  map to it with `as`. They are acceptable only for a value whose type really is not known yet, such as a caught value or
  parsed JSON before it is checked. Do not leave an implicit `any` instead.
- Do not combine a `for` statement with a prefix increment (`++i`). Prefer `for...of` or array methods.

## Checks

`npm run typecheck`, `npm test` and `npm run build` must all pass.
