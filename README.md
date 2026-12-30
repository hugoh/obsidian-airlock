# Airlock

Safer community plugin and theme updates for Obsidian.

![The Updates list: updates that are ready to install, one that is too new, and one that is blocked](media/screenshot.png)

An Obsidian plugin update is new code with full access to your vault, and Obsidian installs the newest release the moment you click **Update**. Airlock sits in front of that button:

- **Minimum release age.** Updates are held until the release, and each file in it, is at least 7 days old (configurable, per plugin if you like). If the newest version is too new, Airlock offers the newest one that isn't.
- **Build attestations.** With a GitHub token set, Airlock verifies GitHub's [artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations) with Sigstore, including that the file was built from the plugin's own repository. By default, an update is blocked if the installed version was attested and the new one isn't. This applies to each file Airlock installs, and **Require attestation** needs all of them to be attested. If you install such an update anyway, later ones are compared with it. A failed verification always blocks. So does an update that suddenly comes from a different repository, or from one that changed owner. If the plugin really moved, use **Forget repository** in Airlock's settings, and Airlock accepts updates from the new one.
- **Review before installing.** Changelog, source diff and a diff of the shipped `main.js` or `theme.css`, inside Obsidian. You can install a held update anyway, after confirming; the approval only applies to the exact files you reviewed.

It gates Obsidian's own **Update** and **Update all** buttons, for plugins and for themes.

## Using it

Open **Review updates** from the ribbon or the command palette. It lists the updates, those ready to install first, with their age, their attestation, and what holds back the others. **All installed** adds everything without an update, with the age and attestation of each installed version. You can filter both by name. With a GitHub token set, **No attestation only** in **All installed** leaves what you installed without one. Both lists show what the last check found, so switching between them is immediate.

**Install all ready** installs every update marked **Ready** or **Ready, with warnings**, after checking each one again. A warning does not hold an update back: it is there, for instance, when a plugin has never published attestations.

The ribbon icon and, on desktop, the status bar show how many updates are ready. The command palette also has **Check for updates** and **Show all installed plugins and themes**.

Airlock checks again on the interval you set, when a release becomes old enough, and when you change the minimum age, the attestation policy or the token. **Check now** does it at once. Settings cover the minimum age, the attestation policy, the check interval, notifications and per-plugin overrides.

Attestation checks need a GitHub token: add one in the settings, which show whether it works. It needs no permissions: [create one on GitHub](https://github.com/settings/personal-access-tokens/new?name=Airlock&expires_in=365). A token is strongly recommended if you have more than 50 plugins, as GitHub only allows 60 requests an hour without one. Without a token, updates are still held by age and reviewable, attestations are not checked, and updates are blocked for plugins set to **Require attestation** and for plugins Airlock has already seen attested. The token is stored per device.

### Keyboard

The review pages can be driven from the keyboard while their tab is active; press `?` there for the list of keys. Open them from the command palette, or give the **Review updates** command a hotkey.

| Key | Action |
| --- | --- |
| `j` / `k` | Next or previous update, or file in **Source changes** |
| `Enter` | Press the selected button, or open the selected file |
| `Tab` | Move through every control |
| `1` `2` `3` | Switch lists or tabs |
| `/` | Filter by name |
| `Esc` | Back to the list, or clear the filter |
| `r` | Check now |
| `e` | Expand or collapse all files |
| `i`, `a` | Select **Install** or **Install all ready**; press `Enter` to confirm |

## Which updates show up

Airlock checks the installed plugins that are in Obsidian's community directory. Plugins that are not in it, such as ones you installed by hand or with BRAT, are not checked, and the check's summary names them.

For each plugin, Airlock reads the plugin's 100 most recent GitHub releases and keeps those that:

- are newer than the installed version,
- are published, not drafts or marked as pre-releases,
- include `main.js` and `manifest.json`,
- are not betas (see below).

Of these, the **Updates** list suggests the newest release that is old enough and works with your version of Obsidian, going by the `minAppVersion` in the release's `manifest.json`. If the newest release is too new, it suggests the newest one that is old enough, and offers to review the newest anyway. If none is old enough yet, it lists the one that will be first, as too new. A release that fails your attestation policy is listed as blocked: Airlock does not skip it for an older one.

### Betas

Obsidian does not look at a plugin's releases to decide whether there is an update. It reads the version in `manifest.json` on the plugin's default branch, then downloads the files of the release with that version. Plugin authors use this to publish betas: a release whose version is above the one on the default branch is never offered by Obsidian, and is installed with tools like BRAT.

Airlock reads the same `manifest.json` and leaves those releases out. They are not listed on the **Updates** list and do not count towards the number of updates ready. **All installed** names the newest beta of each plugin, with a button to review it. Installing it from there goes through the same checks as any other update.

Only the version number comes from the default branch: the files Airlock checks and installs always come from the release. If the default branch's `manifest.json` cannot be read, Airlock goes on using the last version it read for that plugin. If it never read one, or the plugin no longer has that file, Airlock cannot tell betas apart, and treats every release as a regular one.

### Obsidian's Update buttons

When you click **Update** or **Update all** in Obsidian, Obsidian chooses the version, as above, and Airlock checks that exact release. If it does not pass, including if it is marked as a pre-release or has not been published yet, it is held and the review page opens. When **Update all** holds more than one, the page lists them all. So Obsidian may list an update that Airlock holds, and Airlock may suggest an older release than the one Obsidian offers, when the newest is too new.

## Themes

Airlock checks installed themes that are in Obsidian's community theme list the same way as plugins, and lists their updates on the **Updates** list: the release must be old enough, `theme.css` is checked for an attestation like a plugin's `main.js`, and the release's `manifest.json` must name the theme. Releases need `theme.css` and `manifest.json`, and betas are left out as for plugins. The same checks apply when you update a theme from Obsidian's **Appearance** settings. Only the files Airlock checked are installed.

Some themes have no release for the version on their default branch. Obsidian then installs the theme's files from the default branch, as they are at that moment. Airlock lists these updates as blocked. Their review page shows what they would change in `theme.css` and `manifest.json`, and you can install them anyway: Airlock then installs exactly the files it showed you, and nothing if they changed in the meantime.

Old-style themes, a single CSS file with no `manifest.json`, have no version to compare, so Airlock does not look for updates to them. Updating one from **Appearance** is held the same way.

## Mobile

By default, Airlock **blocks plugin and theme updates on mobile**: update on desktop and let your sync bring them over.

Turn on **Allow updates on mobile** to update plugins and themes from a phone or tablet, then restart Obsidian there to get the review page. Updates are then held by age and attestations are verified the same way as on desktop. There is no shipped-code diff. The GitHub token does not sync, so add it on the device too: without it, attestations are not checked there, and updates to plugins that have been attested are blocked.

## If a device cannot verify signatures

Signature verification needs WebCrypto with Ed25519, which arrived in Chromium 137 and Safari 17. An older phone OS may not have it, and neither does desktop Obsidian if its installer is old (Obsidian's auto-update does not update the installer). On startup, Airlock tests this by verifying a known-good attestation that ships with the plugin, and checking that a tampered copy is rejected.

If that fails, Airlock shows a warning in its settings and on the review page, and falls back to checking that an attestation *exists*. That still notices a plugin that stops publishing attestations, but not a forged one. Updates checked this way are marked as not verified, and do not satisfy **Require attestation**.

## What it does not protect against

- **Fresh installs** of a plugin or a theme, CSS snippets, and Obsidian's own updates.
- **Other ways code gets into your vault**: BRAT, Obsidian Sync, git, or copying files.
- **Plugins that are already installed and malicious.** They run with the same privileges as Airlock and can disable it.
- **A malicious release from a compromised repository that stays up longer than your minimum age.** An attacker who controls the repository can produce a valid attestation. Attestations say where a file was built, not that it is safe.
- **An older file from the same plugin, shipped as a new version.** Its attestation is genuine, and attestations do not say which release a file belongs to.
- **Anything else the plugin's repository builds.** An attestation is accepted if it comes from a workflow run in that repository, on any branch, including runs that call a reusable workflow from another repository.
- **A wrong clock.** Release age is measured against your device's clock.
- **Changes to Obsidian's internals.** There is no public API for gating updates, so Airlock wraps private methods. If one is gone, Airlock warns you, but a subtler change could go unnoticed.

## What it talks to

- `api.github.com` and `github.com`: releases, files, attestations and diffs for your installed community plugins and themes
- `raw.githubusercontent.com`: Obsidian's community plugin and theme lists, to map them to repositories, each one's `manifest.json` on its default branch, to tell betas apart, and the files of a theme that has no release
- `tuf-repo-cdn.sigstore.dev`: Sigstore's trusted root

Your token, if you set one, is kept in Obsidian's secret storage and only sent to `api.github.com`.

## License

[MIT](LICENSE)
