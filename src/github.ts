import { errorMessage } from "./assess";
import type { Release } from "./types";

export type Http = (
  url: string,
  headers: Record<string, string>,
) => Promise<{
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}>;

export class RateLimitError extends Error {
  constructor(hasToken: boolean) {
    super(
      `GitHub API rate limit reached. ${
        hasToken
          ? "Airlock will be able to check again once it resets."
          : "Add a token in Airlock's settings for a much higher limit."
      }`,
    );
  }
}

export const NEW_TOKEN_URL = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams(
  {
    name: "Airlock",
    description:
      "Lets the Airlock plugin for Obsidian check plugin and theme updates. No permissions needed.",
    expires_in: "365",
  },
).toString()}`;

function cooldownMs(header: (name: string) => string | undefined): number {
  const retryAfter = Number(header("retry-after")) * 1000;
  const reset =
    header("x-ratelimit-remaining") === "0"
      ? Number(header("x-ratelimit-reset")) * 1000 - Date.now()
      : 0;
  // Capped, so that a wrong clock or a bogus header cannot lock us out for long.
  return Math.min(retryAfter || reset || 60_000, 3_600_000);
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`GitHub request failed with status ${status}`);
  }
}

export interface TrunkEntry {
  version: string;
  etag?: string;
}

/** Where the last known trunk versions are kept, by lowercased repository. */
export interface TrunkStore {
  load(): Record<string, TrunkEntry>;
  save(entries: Record<string, TrunkEntry>): void;
}

function memoryStore(): TrunkStore {
  let entries: Record<string, TrunkEntry> = {};
  return {
    load: () => entries,
    save: (next) => {
      entries = next;
    },
  };
}

/** Keeps the well-formed entries of what was stored, and drops the rest. */
export function trunkEntries(stored: unknown): Record<string, TrunkEntry> {
  if (typeof stored !== "object" || stored === null) return {};
  const entries: Record<string, TrunkEntry> = {};
  for (const [key, value] of Object.entries(stored)) {
    const { version, etag } = (value ?? {}) as Partial<TrunkEntry>;
    if (typeof version !== "string" || !version) continue;
    entries[key] = {
      version,
      ...(typeof etag === "string" && etag && { etag }),
    };
  }
  return entries;
}

function checkRepo(repo: string) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error(`Invalid repo: ${repo}`);
}

export type TokenCheck =
  | { state: "missing" | "invalid" }
  | { state: "valid"; login: string }
  | { state: "unreachable"; reason: string };

interface ApiRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  body: string | null;
  assets: {
    name: string;
    browser_download_url: string;
    updated_at: string | null;
    digest?: string | null;
    size?: number;
  }[];
}

export interface ComparedFile {
  filename: string;
  status: string;
  patch?: string;
}

const toRelease = (r: ApiRelease): Release => ({
  tag: r.tag_name,
  draft: r.draft,
  prerelease: r.prerelease,
  publishedAt: r.published_at,
  notes: r.body ?? "",
  assets: r.assets.map((a) => ({
    name: a.name,
    url: a.browser_download_url,
    updatedAt: a.updated_at,
    size: a.size,
    digest: a.digest?.startsWith("sha256:") ? a.digest.slice(7) : undefined,
  })),
});

export class GitHub {
  /**
   * Answers by URL, for revalidating with their ETag. What is kept is what the
   * caller made of the answer, not GitHub's response, and it is shared: callers
   * must not modify it. In memory only, least recently used dropped first.
   */
  private cache = new Map<
    string,
    { etag: string; value: unknown; size: number }
  >();
  private cachedBytes = 0;
  /** Roughly, in characters of JSON. */
  cacheLimit = 4 * 1024 * 1024;
  /** Counted here because callers further up turn a failed lookup into "could not check". */
  rateLimits = 0;
  private cooldowns = new Map<string | null, number>();

  constructor(
    private http: Http,
    private token: () => string | null,
    private trunkStore: TrunkStore = memoryStore(),
  ) {}

  /** When requests with the current token may be made again; in the past if they already can. */
  blockedUntil(): number {
    return this.cooldowns.get(this.token()) ?? 0;
  }

  private remember(url: string, etag: string, value: unknown) {
    this.forget(url);
    const size = JSON.stringify(value).length;
    if (size > this.cacheLimit) return;
    this.cache.set(url, { etag, value, size });
    this.cachedBytes += size;
    for (const [old] of this.cache) {
      if (this.cachedBytes <= this.cacheLimit) break;
      this.forget(old);
    }
  }

  private forget(url: string) {
    const entry = this.cache.get(url);
    if (!entry) return;
    this.cache.delete(url);
    this.cachedBytes -= entry.size;
  }

  /** `read` turns GitHub's JSON into what the caller keeps; with `cache` off, nothing is kept. */
  private async api<T>(
    repo: string,
    path: string,
    read: (json: unknown) => T,
    { cache = true }: { cache?: boolean } = {},
  ): Promise<T> {
    checkRepo(repo);
    const url = `https://api.github.com/repos/${repo}${path && `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
    };
    const token = this.token();
    if (Date.now() < this.blockedUntil()) {
      this.rateLimits++;
      throw new RateLimitError(token !== null);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const cached = cache ? this.cache.get(url) : undefined;
    if (cached) headers["If-None-Match"] = cached.etag;

    const res = await this.http(url, headers);
    const header = (name: string) =>
      Object.entries(res.headers).find(([k]) => k.toLowerCase() === name)?.[1];
    if (res.status === 304 && cached) {
      // Used again: moves to the back of the queue, unless dropped meanwhile.
      if (this.cache.get(url) === cached) {
        this.cache.delete(url);
        this.cache.set(url, cached);
      }
      return cached.value as T;
    }
    if (res.status === 200) {
      const value = read(JSON.parse(new TextDecoder().decode(res.body)));
      const etag = header("etag");
      if (cache && etag) this.remember(url, etag, value);
      return value;
    }
    if (
      res.status === 429 ||
      (res.status === 403 &&
        (header("x-ratelimit-remaining") === "0" || header("retry-after")))
    ) {
      this.rateLimits++;
      this.cooldowns.set(token, Date.now() + cooldownMs(header));
      throw new RateLimitError(token !== null);
    }
    if (res.status === 401 && token) {
      throw new Error(
        "GitHub rejected your token. Replace or remove it in Airlock's settings.",
      );
    }
    throw new HttpError(res.status);
  }

  async checkToken(): Promise<TokenCheck> {
    const token = this.token();
    if (!token) return { state: "missing" };
    try {
      const res = await this.http("https://api.github.com/user", {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
      });
      if (res.status === 401) return { state: "invalid" };
      if (res.status !== 200) {
        return {
          state: "unreachable",
          reason: `GitHub answered ${res.status}`,
        };
      }
      const { login } = JSON.parse(new TextDecoder().decode(res.body)) as {
        login: string;
      };
      return { state: "valid", login };
    } catch (e) {
      return {
        state: "unreachable",
        reason: errorMessage(e),
      };
    }
  }

  /**
   * The repository's id and its owner's. A name does not identify it: GitHub
   * redirects the old name of one that moved, and anyone can take a free name.
   */
  async repoId(repo: string): Promise<string> {
    return this.api(repo, "", (json) => {
      const { id, owner } = json as { id?: unknown; owner?: { id?: unknown } };
      if (typeof id !== "number" || typeof owner?.id !== "number") {
        throw new Error(`GitHub did not identify ${repo}`);
      }
      return `${id}/${owner.id}`;
    });
  }

  async releases(repo: string): Promise<Release[]> {
    return this.api(repo, "releases?per_page=100", (json) =>
      (json as ApiRelease[]).map(toRelease),
    );
  }

  /**
   * The version in manifest.json on the repository's default branch: the one
   * Obsidian offers. Fetched from raw.githubusercontent.com, without the token.
   *
   * Always asked for, with the ETag of the last answer. If the fetch fails,
   * the last answer stands, so that a network error cannot turn a beta into an
   * update. Null when there is none: callers then treat every release as a
   * regular one.
   */
  async trunkVersion(repo: string): Promise<string | null> {
    checkRepo(repo);
    const key = repo.toLowerCase();
    const known = this.trunkStore.load()[key];
    const remember = (entry: TrunkEntry | null) => {
      const { [key]: _old, ...rest } = this.trunkStore.load();
      this.trunkStore.save(entry ? { ...rest, [key]: entry } : rest);
      return entry?.version ?? null;
    };
    let res: Awaited<ReturnType<Http>>;
    try {
      res = await this.http(
        `https://raw.githubusercontent.com/${repo}/HEAD/manifest.json`,
        known?.etag ? { "If-None-Match": known.etag } : {},
      );
    } catch {
      return known?.version ?? null;
    }
    if (res.status === 304 && known) return known.version;
    if (res.status === 404) return remember(null);
    if (res.status !== 200) return known?.version ?? null;
    let version: unknown;
    try {
      ({ version } = JSON.parse(new TextDecoder().decode(res.body)) as {
        version?: unknown;
      });
    } catch {
      return remember(null);
    }
    if (typeof version !== "string" || !version) return remember(null);
    const etag = Object.entries(res.headers).find(
      ([k]) => k.toLowerCase() === "etag",
    )?.[1];
    return remember({ version, ...(etag && { etag }) });
  }

  /** Forgets the trunk versions of every repository not in `repos`. */
  keepTrunkVersions(repos: Iterable<string>) {
    const keep = new Set([...repos].map((repo) => repo.toLowerCase()));
    const entries = this.trunkStore.load();
    const kept = Object.fromEntries(
      Object.entries(entries).filter(([key]) => keep.has(key)),
    );
    if (Object.keys(kept).length < Object.keys(entries).length) {
      this.trunkStore.save(kept);
    }
  }

  async releaseByTag(repo: string, tag: string): Promise<Release | null> {
    try {
      return await this.api(
        repo,
        `releases/tags/${encodeURIComponent(tag)}`,
        (json) => toRelease(json as ApiRelease),
      );
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  }

  async attestations(repo: string, sha256: string): Promise<unknown[]> {
    try {
      return await this.api(repo, `attestations/sha256:${sha256}`, (json) =>
        (json as { attestations: { bundle: unknown }[] }).attestations.map(
          ({ bundle }) => {
            if (!bundle)
              throw new Error(
                "GitHub returned an attestation without its bundle",
              );
            return bundle;
          },
        ),
      );
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return [];
      throw e;
    }
  }

  async compare(
    repo: string,
    base: string,
    head: string,
  ): Promise<ComparedFile[]> {
    // Large, and rarely asked for twice: not cached.
    return this.api(
      repo,
      `compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      (json) => (json as { files?: ComparedFile[] }).files ?? [],
      { cache: false },
    );
  }

  /** A file on the repository's default branch, as Obsidian downloads it. Without the token. */
  async raw(repo: string, path: string): Promise<Uint8Array> {
    checkRepo(repo);
    const res = await this.http(
      `https://raw.githubusercontent.com/${repo}/HEAD/${path}`,
      {},
    );
    if (res.status !== 200) throw new HttpError(res.status);
    return res.body;
  }

  async download(url: string): Promise<Uint8Array> {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:" || hostname !== "github.com") {
      throw new Error(`Refusing to download from ${url}`);
    }
    const res = await this.http(url, {});
    if (res.status !== 200) throw new HttpError(res.status);
    return res.body;
  }
}
