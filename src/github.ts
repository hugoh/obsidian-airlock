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
      "Lets the Airlock plugin for Obsidian check plugin updates. No permissions needed.",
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
  private cache = new Map<string, { etag: string; body: Uint8Array }>();
  /** Counted here because callers further up turn a failed lookup into "could not check". */
  rateLimits = 0;
  private cooldowns = new Map<string | null, number>();

  constructor(
    private http: Http,
    private token: () => string | null,
  ) {}

  /** When requests with the current token may be made again; in the past if they already can. */
  blockedUntil(): number {
    return this.cooldowns.get(this.token()) ?? 0;
  }

  private async api<T>(repo: string, path: string): Promise<T> {
    checkRepo(repo);
    const url = `https://api.github.com/repos/${repo}/${path}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
    };
    const token = this.token();
    if (Date.now() < this.blockedUntil()) {
      this.rateLimits++;
      throw new RateLimitError(token !== null);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const cached = this.cache.get(url);
    if (cached) headers["If-None-Match"] = cached.etag;

    const res = await this.http(url, headers);
    const header = (name: string) =>
      Object.entries(res.headers).find(([k]) => k.toLowerCase() === name)?.[1];
    let body = res.body;
    if (res.status === 304 && cached) {
      body = cached.body;
    } else if (res.status === 200) {
      const etag = header("etag");
      if (etag) this.cache.set(url, { etag, body });
    } else if (
      res.status === 429 ||
      (res.status === 403 &&
        (header("x-ratelimit-remaining") === "0" || header("retry-after")))
    ) {
      this.rateLimits++;
      this.cooldowns.set(token, Date.now() + cooldownMs(header));
      throw new RateLimitError(token !== null);
    } else if (res.status === 401 && token) {
      throw new Error(
        "GitHub rejected your token. Replace or remove it in Airlock's settings.",
      );
    } else {
      throw new HttpError(res.status);
    }
    return JSON.parse(new TextDecoder().decode(body)) as T;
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

  async releases(repo: string): Promise<Release[]> {
    return (await this.api<ApiRelease[]>(repo, "releases?per_page=100")).map(
      toRelease,
    );
  }

  /**
   * The version in manifest.json on the repository's default branch: the one
   * Obsidian offers. Null when it cannot be read, so callers fall back to the
   * releases alone. Fetched from raw.githubusercontent.com, without the token.
   */
  async trunkVersion(repo: string): Promise<string | null> {
    checkRepo(repo);
    try {
      const res = await this.http(
        `https://raw.githubusercontent.com/${repo}/HEAD/manifest.json`,
        {},
      );
      if (res.status !== 200) return null;
      const { version } = JSON.parse(new TextDecoder().decode(res.body)) as {
        version?: unknown;
      };
      return typeof version === "string" && version ? version : null;
    } catch {
      return null;
    }
  }

  async releaseByTag(repo: string, tag: string): Promise<Release | null> {
    try {
      return toRelease(
        await this.api<ApiRelease>(
          repo,
          `releases/tags/${encodeURIComponent(tag)}`,
        ),
      );
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  }

  async attestations(repo: string, sha256: string): Promise<unknown[]> {
    let res: { attestations: { bundle: unknown }[] };
    try {
      res = await this.api(repo, `attestations/sha256:${sha256}`);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return [];
      throw e;
    }
    return res.attestations.map(({ bundle }) => {
      if (!bundle)
        throw new Error("GitHub returned an attestation without its bundle");
      return bundle;
    });
  }

  async compare(
    repo: string,
    base: string,
    head: string,
  ): Promise<ComparedFile[]> {
    const res = await this.api<{ files?: ComparedFile[] }>(
      repo,
      `compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
    );
    return res.files ?? [];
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
