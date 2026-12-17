# Contributing

PR titles must follow [Conventional Commits](https://www.conventionalcommits.org).

## Development

Tooling is managed by [mise](https://mise.jdx.dev):

```sh
mise install
bun install
bun run dev                # rebuild main.js on change
bun run test               # unit tests
bun run test:e2e           # runs the plugin in a real Obsidian (opens a window)
bun run test:e2e:container # the same, in a Linux container under a virtual display
bun run build              # typecheck + production bundle
hk check --all             # linters, typecheck, unit tests
```

## Releasing

Releases are driven by release-please. Merging its release PR tags the version and opens a draft; the `publish` job in `.github/workflows/ci.yml` builds, attests the assets, uploads them and only then publishes the draft.

The workflow needs the repository variable `RELEASE_APP_CLIENT_ID` and the secret `RELEASE_APP_PRIVATE_KEY`.
