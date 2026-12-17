/**
 * Differential test: real attestations from community plugins, and tampered copies of them,
 * through Airlock's verifier and through `gh attestation verify`.
 *
 *   bun scripts/sigstore-crosscheck.ts <index.json>
 *   bun scripts/sigstore-crosscheck.ts              (fetches the pinned releases below)
 *
 * gh is given Airlock's policy: the run must belong to the plugin's repository, but the signing
 * workflow may be a reusable one from elsewhere (QuickAdd and Smart Connections build that way).
 *
 * Exits non-zero if Airlock accepts anything gh rejects, or rejects a genuine attestation.
 * Needs network access and an authenticated gh.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetStatus } from "../src/attestation";
import { sigstoreVerifier } from "../src/sigstore";

const PINNED: [repo: string, tag: string][] = [
  ["hugoh/obsidian-search-open", "0.4.0"],
  ["chhoumann/quickadd", "2.35.0"],
  ["silentvoid13/Templater", "2.27.0"],
  ["obsidian-tasks-group/obsidian-tasks", "8.7.0"],
  ["vinzent03/obsidian-git", "2.44.0"],
];

// biome-ignore lint/suspicious/noExplicitAny: bundles are mutated structurally
type Bundle = any;
interface Entry {
  dir: string;
  repo: string;
  tag: string;
  digest: string;
  bundles: Bundle[];
}

function gh(args: string[]) {
  const run = Bun.spawnSync(["gh", ...args]);
  return {
    ok: run.exitCode === 0,
    out: run.stdout.toString(),
    err: run.stderr.toString(),
  };
}

async function fetchPinned(root: string): Promise<Entry[]> {
  return Promise.all(
    PINNED.map(async ([repo, tag], i) => {
      const res = await fetch(
        `https://github.com/${repo}/releases/download/${tag}/main.js`,
      );
      if (!res.ok) throw new Error(`${repo}@${tag}: ${res.status}`);
      const data = new Uint8Array(await res.arrayBuffer());
      const digest = createHash("sha256").update(data).digest("hex");
      const api = gh(["api", `repos/${repo}/attestations/sha256:${digest}`]);
      if (!api.ok) throw new Error(`${repo}@${tag}: ${api.err}`);
      const dir = mkdtempSync(join(root, `${i}-`));
      writeFileSync(join(dir, "main.js"), data);
      const { attestations } = JSON.parse(api.out) as {
        attestations: { bundle: Bundle }[];
      };
      return {
        dir,
        repo,
        tag,
        digest,
        bundles: attestations.map((a) => a.bundle),
      };
    }),
  );
}

const flip = (b64: string) => {
  const bytes = Buffer.from(b64, "base64");
  const at = bytes.length >> 1;
  bytes[at] = (bytes[at] ?? 0) ^ 1;
  return bytes.toString("base64");
};
const payloadWith = (b: Bundle, edit: (statement: Bundle) => void) => {
  const statement = JSON.parse(atob(b.dsseEnvelope.payload));
  edit(statement);
  b.dsseEnvelope.payload = btoa(JSON.stringify(statement));
};
const tlog = (b: Bundle) => b.verificationMaterial.tlogEntries[0];
const cert = (b: Bundle) =>
  b.verificationMaterial.certificate ??
  b.verificationMaterial.x509CertificateChain.certificates[0];

function mutations(other: Bundle): Record<string, (b: Bundle) => void> {
  return {
    "signature bit flipped": (b) => {
      b.dsseEnvelope.signatures[0].sig = flip(b.dsseEnvelope.signatures[0].sig);
    },
    "no signatures": (b) => {
      b.dsseEnvelope.signatures = [];
    },
    "payload reserialised": (b) =>
      payloadWith(b, (s) => Object.assign(s, { extra: 1 })),
    "predicate edited": (b) =>
      payloadWith(b, (s) => {
        s.predicate = {};
      }),
    "payload type changed": (b) => {
      b.dsseEnvelope.payloadType = "text/plain";
    },
    "certificate from another bundle": (b) => {
      cert(b).rawBytes = cert(other).rawBytes;
    },
    "certificate bit flipped": (b) => {
      cert(b).rawBytes = flip(cert(b).rawBytes);
    },
    "no log entry": (b) => {
      b.verificationMaterial.tlogEntries = [];
    },
    "log entry from another bundle": (b) => {
      b.verificationMaterial.tlogEntries = structuredClone(
        other.verificationMaterial.tlogEntries,
      );
    },
    "integrated time shifted": (b) => {
      tlog(b).integratedTime = String(
        Number(tlog(b).integratedTime) + 86_400 * 3650,
      );
    },
    "log body altered": (b) => {
      tlog(b).canonicalizedBody = flip(tlog(b).canonicalizedBody);
    },
    "inclusion promise altered": (b) => {
      if (tlog(b).inclusionPromise)
        tlog(b).inclusionPromise.signedEntryTimestamp = flip(
          tlog(b).inclusionPromise.signedEntryTimestamp,
        );
      else tlog(b).inclusionPromise = { signedEntryTimestamp: btoa("forged") };
    },
    "inclusion proof root altered": (b) => {
      if (tlog(b).inclusionProof)
        tlog(b).inclusionProof.rootHash = flip(tlog(b).inclusionProof.rootHash);
      else tlog(b).inclusionProof = {};
    },
    "checkpoint altered": (b) => {
      const proof = tlog(b).inclusionProof;
      if (proof?.checkpoint)
        proof.checkpoint.envelope = proof.checkpoint.envelope.replace(
          /\d/,
          "0",
        );
      else tlog(b).inclusionProof = { checkpoint: { envelope: "forged" } };
    },
    "inclusion proof removed": (b) => {
      delete tlog(b).inclusionProof;
    },
    "inclusion promise removed": (b) => {
      delete tlog(b).inclusionPromise;
    },
  };
}

const isProvenance = (b: Bundle) =>
  JSON.parse(atob(b.dsseEnvelope.payload)).predicateType ===
  "https://slsa.dev/provenance/v1";

const root = mkdtempSync(join(tmpdir(), "airlock-crosscheck-"));
const index = process.argv[2];
const entries: Entry[] = index
  ? (JSON.parse(readFileSync(index, "utf8")) as Entry[])
  : await fetchPinned(root);
const verify = sigstoreVerifier();
const trustedRoot = gh(["attestation", "trusted-root"]);
if (!trustedRoot.ok) throw new Error(trustedRoot.err);
writeFileSync(join(root, "trusted-root.jsonl"), trustedRoot.out);
const ours = async (repo: string, digest: string, bundle: Bundle) =>
  (await assetStatus(repo, digest, async () => [bundle], verify)) === "valid";
const theirs = (file: string, repo: string, bundle: Bundle) => {
  const path = join(root, "bundle.json");
  writeFileSync(path, JSON.stringify(bundle));
  return gh([
    "attestation",
    "verify",
    file,
    "--repo",
    repo,
    "--cert-identity-regex",
    "^https://github\\.com/",
    "--bundle",
    path,
    "--custom-trusted-root",
    join(root, "trusted-root.jsonl"),
  ]);
};

let cases = 0;
const unsafe: string[] = [];
const broken: string[] = [];
const stricter: Record<string, number> = {};
const all = entries.flatMap((e) =>
  e.bundles.filter(isProvenance).map((bundle) => ({ ...e, bundle })),
);

async function compare(
  name: string,
  who: string,
  a: boolean,
  file: string,
  repo: string,
  b: Bundle,
) {
  cases++;
  const reference = theirs(file, repo, b);
  if (a && !reference.ok)
    unsafe.push(
      `${who}: ${name}\n    gh: ${reference.err.trim().slice(0, 400)}`,
    );
  else if (!a && reference.ok) stricter[name] = (stricter[name] ?? 0) + 1;
  return reference;
}

for (const [i, e] of all.entries()) {
  const file = join(e.dir, "main.js");
  const who = `${e.repo}@${e.tag}`;
  const genuine = await ours(e.repo, e.digest, e.bundle);
  const reference = await compare(
    "genuine",
    who,
    genuine,
    file,
    e.repo,
    e.bundle,
  );
  if (!genuine)
    broken.push(`${who} (gh ${reference.ok ? "accepts" : "rejects too"})`);

  const other = all.find((o) => o.repo !== e.repo)?.bundle ?? e.bundle;
  const changed = join(root, "main.js");
  writeFileSync(changed, Buffer.concat([readFileSync(file), Buffer.from(" ")]));
  const changedDigest = createHash("sha256")
    .update(readFileSync(changed))
    .digest("hex");
  await compare(
    "file altered",
    who,
    await ours(e.repo, changedDigest, e.bundle),
    changed,
    e.repo,
    e.bundle,
  );
  await compare(
    "another repository",
    who,
    await ours("obsidianmd/obsidian-sample-plugin", e.digest, e.bundle),
    file,
    "obsidianmd/obsidian-sample-plugin",
    e.bundle,
  );
  for (const [name, mutate] of Object.entries(mutations(other))) {
    if (!all.some((o) => o.repo !== e.repo) && name.includes("another bundle"))
      continue;
    const b = structuredClone(e.bundle);
    mutate(b);
    await compare(name, who, await ours(e.repo, e.digest, b), file, e.repo, b);
  }
  console.log(`${i + 1}/${all.length} ${who}`);
}
rmSync(root, { recursive: true });

console.log(`\n${all.length} genuine attestations, ${cases} cases`);
console.log(`Airlock accepted, gh rejected: ${unsafe.length}`);
for (const line of unsafe) console.log(`  ${line}`);
console.log(`Genuine attestations Airlock rejected: ${broken.length}`);
for (const line of broken) console.log(`  ${line}`);
console.log("Airlock rejected, gh accepted:", stricter);
process.exit(unsafe.length || broken.length || all.length === 0 ? 1 : 0);
