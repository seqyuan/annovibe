# Release Package Guardrails

- npm package should keep a source-minimized layout: publish production `.next` artifacts, `bin/`, default markdown files, `public/`, `next.config.mjs`, and `package.json`. The config is `.mjs`, not `.ts`: a `.ts` config is transpiled by SWC at startup, and the native SWC binding needs glibc >= 2.30 (see `AGENTS.md`).
- Do not publish `app/`, `components/`, `hooks/`, `docs/`, `scripts/`, `node_modules`, dev `.next` output, source maps, or trace files.
- Keep build-only frontend libraries in `devDependencies`. This includes CodeMirror packages, markdown/rendering packages, Streamdown/Shiki/Mermaid, document viewers, ANSI rendering, and similar browser/build-time packages already bundled into production `.next` chunks.
- Runtime `dependencies` should stay limited to packages required after install by the CLI/server runtime.
- `scripts/check-npm-pack.mjs` enforces runtime dependency and publish-content guardrails.

Before publishing:

```bash
npm run build
npm run pack:check
npm pack --dry-run --json --ignore-scripts
```

Notes:

- Do not run `next build` during ordinary development. Use it only for release/package validation.
- In a dev worktree, `npm run pack:check` is expected to fail until production `.next` artifacts exist.
