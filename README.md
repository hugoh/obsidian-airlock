# Airlock

Safer community plugin updates for Obsidian.

An Obsidian plugin update is new code with full access to your vault, and Obsidian installs the newest release the moment you click **Update**. Airlock sits in front of that button:

- **Minimum release age.** Updates are held until the release, and each file in it, is at least 7 days old (configurable, per plugin if you like). If the newest version is too new, Airlock offers the newest one that isn't.
- **Build attestations.** With a GitHub token set, Airlock verifies GitHub's [artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations) with Sigstore, including that the file was built from the plugin's own repository. By default, an update is blocked if the installed version was attested and the new one isn't. A failed verification always blocks. So does an update that suddenly comes from a different repository.
- **Review before installing.** Changelog, source diff and a diff of the shipped `main.js`, inside Obsidian. You can install a held update anyway, after confirming; the approval only applies to the exact files you reviewed.

It gates Obsidian's own **Update** and **Update all** buttons.

## Using it

Open **Review plugin updates** from the ribbon or the command palette. Its **Installed plugins** tab shows the installed and newest version of each plugin, their age and attestation, and whether the newest one passes your policy. Settings cover the minimum age, the attestation policy, the check interval, notifications and per-plugin overrides.

Attestation checks need a GitHub token: add one in the settings, which show whether it works. It needs no permissions: [create one on GitHub](https://github.com/settings/personal-access-tokens/new?name=Airlock&expires_in=365). A token is strongly recommended if you have more than 50 plugins, as GitHub only allows 60 requests an hour without one. Without a token, updates are still held by age and reviewable, attestations are not checked, and updates are blocked for plugins set to **Require attestation** and for plugins Airlock has already seen attested. The token is stored per device.

## Mobile

By default, Airlock **blocks plugin updates on mobile**: update on desktop and let your sync bring them over.

Turn on **Allow plugin updates on mobile** to update from a phone or tablet. Updates are then held by age and attestations are verified the same way as on desktop. There is no shipped-code diff. The GitHub token does not sync, so add it on the device too: without it, attestations are not checked there, and updates to plugins that have been attested are blocked.

## If a device cannot verify signatures

Signature verification needs WebCrypto with Ed25519, which arrived in Chromium 137 and Safari 17. An older phone OS may not have it, and neither does desktop Obsidian if its installer is old (Obsidian's auto-update does not update the installer). On startup, Airlock tests this by verifying a known-good attestation that ships with the plugin, and checking that a tampered copy is rejected.

If that fails, Airlock shows a warning in its settings and on the review page, and falls back to checking that an attestation *exists*. That still notices a plugin that stops publishing attestations, but not a forged one. Updates checked this way are marked as not verified, and do not satisfy **Require attestation**.

## What it does not protect against

- **Fresh installs** of a plugin, **themes**, and Obsidian's own updates.
- **Other ways code gets into your vault**: BRAT, Obsidian Sync, git, or copying files.
- **Plugins that are already installed and malicious.** They run with the same privileges as Airlock and can disable it.
- **A malicious release from a compromised repository that stays up longer than your minimum age.** An attacker who controls the repository can produce a valid attestation. Attestations say where a file was built, not that it is safe.
- **An older file from the same plugin, shipped as a new version.** Its attestation is genuine, and attestations do not say which release a file belongs to.
- **Anything else the plugin's repository builds.** An attestation is accepted if it comes from a workflow run in that repository, on any branch, including runs that call a reusable workflow from another repository.
- **A wrong clock.** Release age is measured against your device's clock.
- **Changes to Obsidian's internals.** There is no public API for gating updates, so Airlock wraps a private method. If the method is gone, Airlock warns you, but a subtler change could go unnoticed.

## What it talks to

- `api.github.com` and `github.com`: releases, files, attestations and diffs for your installed community plugins
- `raw.githubusercontent.com`: Obsidian's community plugin list, to map plugins to repositories
- `tuf-repo-cdn.sigstore.dev`: Sigstore's trusted root

Your token, if you set one, is kept in Obsidian's secret storage and only sent to `api.github.com`.

## License

[MIT](LICENSE)
