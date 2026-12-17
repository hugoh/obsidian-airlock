import { describe, expect, test } from "bun:test";
import { assetStatus, presenceVerifier, type Verifier } from "./attestation";

const DIGEST = "aa11";
const statement = (digest: string) =>
  new TextEncoder().encode(
    JSON.stringify({
      predicateType: "https://slsa.dev/provenance/v1",
      subject: [{ digest: { sha256: digest } }],
    }),
  );
const bundle = (digest: string) => ({
  dsseEnvelope: {
    payload: btoa(new TextDecoder().decode(statement(digest))),
  },
});
const has =
  (...bundles: unknown[]) =>
  async () =>
    bundles;
const verifies =
  (digest: string): Verifier =>
  async () => ({ kind: "verified", payload: statement(digest) });

describe("assetStatus", () => {
  test("no attestations", async () => {
    expect(await assetStatus("o/r", DIGEST, has(), verifies(DIGEST))).toBe(
      "none",
    );
  });

  test("lookup failure", async () => {
    const fail = async () => {
      throw new Error("offline");
    };
    expect(await assetStatus("o/r", DIGEST, fail, verifies(DIGEST))).toBe(
      "unknown",
    );
  });

  test("verified, for this file", async () => {
    expect(await assetStatus("o/r", DIGEST, has({}), verifies(DIGEST))).toBe(
      "valid",
    );
  });

  test("verified, but for some other file", async () => {
    expect(await assetStatus("o/r", DIGEST, has({}), verifies("bb22"))).toBe(
      "invalid",
    );
  });

  test("signature rejected", async () => {
    const reject: Verifier = async () => ({ kind: "rejected" });
    expect(await assetStatus("o/r", DIGEST, has({}), reject)).toBe("invalid");
  });

  test("verifier unavailable", async () => {
    const down: Verifier = async () => {
      throw new Error("TUF unreachable");
    };
    expect(await assetStatus("o/r", DIGEST, has({}), down)).toBe("unknown");
  });

  test("explains why a check could not be completed", async () => {
    const fail = async () => {
      throw new Error("GitHub answered 403: rate limited");
    };
    const lookupProblems: string[] = [];
    await assetStatus("o/r", DIGEST, fail, verifies(DIGEST), lookupProblems);
    expect(lookupProblems).toEqual(["GitHub answered 403: rate limited"]);

    const down: Verifier = async () => {
      throw new Error("TUF unreachable");
    };
    const verifyProblems: string[] = [];
    await assetStatus("o/r", DIGEST, has({}), down, verifyProblems);
    expect(verifyProblems).toEqual(["TUF unreachable"]);
  });

  test("one good attestation among bad ones is enough", async () => {
    let n = 0;
    const second: Verifier = async () =>
      n++ === 0
        ? { kind: "rejected" }
        : { kind: "verified", payload: statement(DIGEST) };
    expect(await assetStatus("o/r", DIGEST, has({}, {}), second)).toBe("valid");
  });
});

describe("what the attestation claims", () => {
  test.each(["https://example.com/i-looked-at-this/v1", undefined])(
    "a signed statement that is not build provenance (%p) does not count",
    async (predicateType) => {
      const payload = new TextEncoder().encode(
        JSON.stringify({
          predicateType,
          subject: [{ digest: { sha256: "aa" } }],
        }),
      );
      const status = await assetStatus(
        "o/r",
        "aa",
        async () => [{}],
        async () => ({ kind: "verified", payload }),
      );
      expect(status).toBe("invalid");
    },
  );
});

describe("GitHub's release attestations", () => {
  const bundle = (predicateType: string) => ({
    dsseEnvelope: { payload: btoa(JSON.stringify({ predicateType })) },
  });
  const release = bundle("https://in-toto.io/attestation/release/v0.2");
  const rejectAll = async () => ({ kind: "rejected" }) as const;

  test("are not failed build attestations", async () => {
    expect(
      await assetStatus("o/r", "aa", async () => [release], rejectAll),
    ).toBe("none");
  });

  test("do not excuse a build attestation that fails", async () => {
    const provenance = bundle("https://slsa.dev/provenance/v1");
    expect(
      await assetStatus(
        "o/r",
        "aa",
        async () => [release, provenance],
        rejectAll,
      ),
    ).toBe("invalid");
  });
});

describe("presenceVerifier", () => {
  test("reports a matching subject as present, never valid", async () => {
    expect(
      await assetStatus("o/r", DIGEST, has(bundle(DIGEST)), presenceVerifier),
    ).toBe("present");
  });

  test("a subject for another file is invalid", async () => {
    expect(
      await assetStatus("o/r", DIGEST, has(bundle("bb22")), presenceVerifier),
    ).toBe("invalid");
  });
});
