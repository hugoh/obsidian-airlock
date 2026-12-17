import { describe, expect, test } from "bun:test";
import type { TrustedRoot } from "@freedomofpress/sigstore-browser";
import { assetStatus } from "./attestation";
import bundle from "./selftest/search-open-0.4.0.sigstore.json";
import root from "./selftest/trusted-root.json";
import { sigstoreVerifier } from "./sigstore";

// main.js from hugoh/obsidian-search-open 0.4.0, and the real attestation GitHub holds for it.
const DIGEST =
  "d48c8da887b99a5394cfed7f834fb945645fd229afb7b7b4bdd4658e55c72505";
const verify = sigstoreVerifier(async () => root as unknown as TrustedRoot);
const status = (repo: string, b: unknown = bundle, digest = DIGEST) =>
  assetStatus(repo, digest, async () => [b], verify);

describe("sigstoreVerifier", () => {
  test("a real attestation from the plugin's repo", async () => {
    expect(await status("hugoh/obsidian-search-open")).toBe("valid");
  });

  test("repository names are case-insensitive", async () => {
    expect(await status("HugoH/Obsidian-Search-Open")).toBe("valid");
  });

  test.each(["evil/obsidian-search-open", "hugoh/obsidian-search"])(
    "a real attestation from another repo (%s)",
    async (repo) => {
      expect(await status(repo)).toBe("invalid");
    },
  );

  test("a tampered payload", async () => {
    const bad = structuredClone(bundle);
    bad.dsseEnvelope.payload = btoa(
      atob(bad.dsseEnvelope.payload).replace("main.js", "evil.js"),
    );
    expect(await status("hugoh/obsidian-search-open", bad)).toBe("invalid");
  });

  test("a valid attestation that is about a different file", async () => {
    expect(
      await status("hugoh/obsidian-search-open", bundle, "ab".repeat(32)),
    ).toBe("invalid");
  });

  test("junk", async () => {
    expect(await status("hugoh/obsidian-search-open", {})).toBe("invalid");
  });

  test("the trust root being unreachable is unknown, not invalid", async () => {
    const offline = sigstoreVerifier(async () => {
      throw new Error("offline");
    });
    expect(
      await assetStatus(
        "hugoh/obsidian-search-open",
        DIGEST,
        async () => [bundle],
        offline,
      ),
    ).toBe("unknown");
  });
});
