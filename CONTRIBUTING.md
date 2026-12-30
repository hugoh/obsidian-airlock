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
bun run screenshot         # retakes media/: the README image and the 1200x800 one for the community directory
bun run build              # typecheck + production bundle
hk check --all             # linters, typecheck, unit tests
```

## Releasing

Merging a `feat`, `fix`, `perf` or breaking change into `main` releases it. In `.github/workflows/ci.yml`, `version` picks the number, `build` builds the assets, `tag` commits `manifest.json` and `package.json` and tags that commit, and `publish` attests and uploads the assets. They are separate so that no dependency runs in a job that can push or sign.

`tag` uses the `release` environment, limited to `main`, and its secret `OBSIDIAN_RELEASE_PRIVATE_KEY`, the key of the app allowed to push there.
