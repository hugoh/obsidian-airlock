import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  GitHub,
  type Http,
  RateLimitError,
  type TrunkEntry,
  trunkEntries,
} from "./github";

function fake(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const http: Http = async (url, requestHeaders) => {
    calls.push({ url, headers: requestHeaders });
    return {
      status,
      headers,
      body: new TextEncoder().encode(JSON.stringify(body)),
    };
  };
  return { http, calls };
}

const gh = (http: Http, token: string | null = null) =>
  new GitHub(http, () => token);

describe("GitHub", () => {
  test("maps releases", async () => {
    const { http } = fake(200, [
      {
        tag_name: "1.0.0",
        draft: false,
        prerelease: false,
        published_at: "2026-01-01T00:00:00Z",
        body: "notes",
        assets: [
          {
            name: "main.js",
            browser_download_url: "https://github.com/o/r/main.js",
            updated_at: "2026-01-02T00:00:00Z",
            digest: "sha256:abc",
            size: 123,
          },
        ],
      },
    ]);
    expect(await gh(http).releases("o/r")).toEqual([
      {
        tag: "1.0.0",
        draft: false,
        prerelease: false,
        publishedAt: "2026-01-01T00:00:00Z",
        notes: "notes",
        assets: [
          {
            name: "main.js",
            url: "https://github.com/o/r/main.js",
            updatedAt: "2026-01-02T00:00:00Z",
            digest: "abc",
            size: 123,
          },
        ],
      },
    ]);
  });

  test("identifies a repository by its id and its owner's, which a name does not", async () => {
    const { http, calls } = fake(200, { id: 12, owner: { id: 34 } });
    expect(await gh(http).repoId("o/r")).toBe("12/34");
    expect(calls[0]?.url).toBe("https://api.github.com/repos/o/r");
  });

  test("does not take an answer without ids for an identity", async () => {
    const { http } = fake(200, { message: "?" });
    await expect(gh(http).repoId("o/r")).rejects.toThrow(/identify/);
  });

  test("sends the token to the API", async () => {
    const { http, calls } = fake(200, []);
    await gh(http, "secret").releases("o/r");
    expect(calls[0]?.headers.Authorization).toBe("Bearer secret");
  });

  test("never sends the token with a download", async () => {
    const { http, calls } = fake(200, {});
    await gh(http, "secret").download("https://github.com/o/r/main.js");
    expect(calls[0]?.headers.Authorization).toBeUndefined();
  });

  test.each(["http://github.com/o/r/main.js", "https://evil.example/main.js"])(
    "refuses to download from %s",
    async (url) => {
      const { http, calls } = fake(200, {});
      await expect(gh(http).download(url)).rejects.toThrow(/Refusing/);
      expect(calls).toEqual([]);
    },
  );

  test.each(["o/r/../../x", "o", "o/r?x=1"])(
    "rejects repo %p",
    async (repo) => {
      const { http } = fake(200, []);
      await expect(gh(http).releases(repo)).rejects.toThrow(/Invalid repo/);
    },
  );

  test("an exhausted rate limit is its own error", async () => {
    const { http } = fake(403, {}, { "x-ratelimit-remaining": "0" });
    await expect(gh(http).releases("o/r")).rejects.toThrow(RateLimitError);
  });

  test.each<[string, number, Record<string, string>]>([
    ["a secondary limit", 403, { "retry-after": "60" }],
    ["a 429", 429, {}],
  ])("%s is a rate limit, and is counted", async (_name, status, headers) => {
    const client = gh(fake(status, {}, headers).http);
    await expect(client.releases("o/r")).rejects.toThrow(RateLimitError);
    expect(client.rateLimits).toBe(1);
  });

  test("any other 403 is not a rate limit", async () => {
    const client = gh(fake(403, {}, { "x-ratelimit-remaining": "42" }).http);
    await expect(client.releases("o/r")).rejects.toThrow(/status 403/);
    expect(client.rateLimits).toBe(0);
  });

  test("a rejected token is named as the problem", async () => {
    await expect(gh(fake(401, {}).http, "old").releases("o/r")).rejects.toThrow(
      "GitHub rejected your token. Replace or remove it in Airlock's settings.",
    );
  });

  test("a 401 without a token does not blame a token", async () => {
    await expect(gh(fake(401, {}).http).releases("o/r")).rejects.toThrow(
      "GitHub request failed with status 401",
    );
  });

  describe("trunkVersion", () => {
    test("reads manifest.json on the default branch, without the token", async () => {
      const { http, calls } = fake(200, { id: "x", version: "1.2.3" });
      expect(await gh(http, "secret").trunkVersion("o/r")).toBe("1.2.3");
      expect(calls).toEqual([
        {
          url: "https://raw.githubusercontent.com/o/r/HEAD/manifest.json",
          headers: {},
        },
      ]);
    });

    test.each([
      [404, "Not Found"],
      [200, { id: "x" }],
      [200, ["1.2.3"]],
    ])("unknown when it cannot be read (%p %p)", async (status, body) => {
      expect(await gh(fake(status, body).http).trunkVersion("o/r")).toBeNull();
    });

    test("unknown when offline", async () => {
      const http: Http = () => Promise.reject(new Error("offline"));
      expect(await gh(http).trunkVersion("o/r")).toBeNull();
    });
  });

  describe("trunkVersion, asked again", () => {
    /** Answers in turn; an Error is thrown, as when offline. */
    function scripted(
      answers: ({ status: number; body?: unknown; etag?: string } | Error)[],
    ) {
      const calls: Record<string, string>[] = [];
      const http: Http = async (_url, headers) => {
        calls.push(headers);
        const next = answers.shift();
        if (!next) throw new Error("no more answers");
        if (next instanceof Error) throw next;
        return {
          status: next.status,
          headers: (next.etag ? { ETag: next.etag } : {}) as Record<
            string,
            string
          >,
          body: new TextEncoder().encode(JSON.stringify(next.body ?? "")),
        };
      };
      let stored: Record<string, TrunkEntry> = {};
      const github = new GitHub(http, () => null, {
        load: () => stored,
        save: (entries) => {
          stored = entries;
        },
      });
      return { github, calls, stored: () => stored };
    }

    const v = (version: string, etag = `"${version}"`) => ({
      status: 200,
      body: { version },
      etag,
    });

    test("always asks, with the ETag of the last answer", async () => {
      const { github, calls } = scripted([v("1.0.0"), { status: 304 }]);
      await github.trunkVersion("o/r");
      expect(await github.trunkVersion("O/R")).toBe("1.0.0");
      expect(calls).toEqual([{}, { "If-None-Match": '"1.0.0"' }]);
    });

    test("takes a new version", async () => {
      const { github } = scripted([v("1.0.0"), v("1.1.0")]);
      await github.trunkVersion("o/r");
      expect(await github.trunkVersion("o/r")).toBe("1.1.0");
    });

    test.each([
      ["offline", new Error("offline")],
      ["rate limited", { status: 429 }],
      ["a server error", { status: 503 }],
    ])("keeps the last answer when %s", async (_name, failure) => {
      const { github } = scripted([v("1.0.0"), failure, v("1.1.0")]);
      await github.trunkVersion("o/r");
      expect(await github.trunkVersion("o/r")).toBe("1.0.0");
      expect(await github.trunkVersion("o/r")).toBe("1.1.0");
    });

    test.each([
      ["gone", { status: 404 }],
      ["without a version", { status: 200, body: { id: "x" } }],
    ])("forgets it once the manifest is %s", async (_name, answer) => {
      const { github, stored } = scripted([v("1.0.0"), answer]);
      await github.trunkVersion("o/r");
      expect(await github.trunkVersion("o/r")).toBeNull();
      expect(stored()).toEqual({});
    });
  });

  test("forgets the trunk versions of repositories not kept", () => {
    let stored: Record<string, TrunkEntry> = {
      "o/kept": { version: "1.0.0" },
      "o/gone": { version: "2.0.0" },
    };
    let saves = 0;
    const github = new GitHub(fake(200, {}).http, () => null, {
      load: () => stored,
      save: (entries) => {
        stored = entries;
        saves++;
      },
    });
    github.keepTrunkVersions(["O/Kept", "o/new"]);
    expect(stored).toEqual({ "o/kept": { version: "1.0.0" } });
    github.keepTrunkVersions(["o/kept"]);
    expect(saves).toBe(1);
  });

  test("stored trunk versions are checked when loaded", () => {
    expect(trunkEntries(null)).toEqual({});
    expect(trunkEntries("x")).toEqual({});
    expect(
      trunkEntries({
        good: { version: "1.0.0", etag: '"e"' },
        noEtag: { version: "1.0.0", etag: 5 },
        older: { version: "1.0.0", at: 1 },
        noVersion: { etag: '"e"' },
        empty: null,
      }),
    ).toEqual({
      good: { version: "1.0.0", etag: '"e"' },
      noEtag: { version: "1.0.0" },
      older: { version: "1.0.0" },
    });
  });

  test("raw reads the default branch, without the token", async () => {
    const { http, calls } = fake(200, "x{}");
    expect(
      new TextDecoder().decode(
        await gh(http, "secret").raw("o/r", "theme.css"),
      ),
    ).toBe('"x{}"');
    expect(calls).toEqual([
      {
        url: "https://raw.githubusercontent.com/o/r/HEAD/theme.css",
        headers: {},
      },
    ]);
    await expect(
      gh(fake(404, {}).http).raw("o/r", "theme.css"),
    ).rejects.toThrow("404");
  });

  test("a missing release is null", async () => {
    const { http } = fake(404, {});
    expect(await gh(http).releaseByTag("o/r", "1.0.0")).toBeNull();
  });

  describe("checkToken", () => {
    test("a working token, with whose it is", async () => {
      const { http, calls } = fake(200, { login: "octocat" });
      expect(await gh(http, "t").checkToken()).toEqual({
        state: "valid",
        login: "octocat",
      });
      expect(calls).toEqual([
        {
          url: "https://api.github.com/user",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: "Bearer t",
          },
        },
      ]);
    });

    test("no token makes no request", async () => {
      const { http, calls } = fake(200, {});
      expect(await gh(http).checkToken()).toEqual({ state: "missing" });
      expect(calls).toEqual([]);
    });

    test("401 is an invalid token", async () => {
      const { http } = fake(401, {});
      expect(await gh(http, "t").checkToken()).toEqual({ state: "invalid" });
    });

    test.each([403, 429, 500])("%i says nothing about the token", async (s) => {
      const { http } = fake(s, {});
      expect((await gh(http, "t").checkToken()).state).toBe("unreachable");
    });

    test("being offline says nothing about the token", async () => {
      const http: Http = async () => {
        throw new Error("offline");
      };
      expect((await gh(http, "t").checkToken()).state).toBe("unreachable");
    });
  });

  describe("attestations", () => {
    test("404 means there are none", async () => {
      const { http } = fake(404, {});
      expect(await gh(http).attestations("o/r", "abc")).toEqual([]);
    });

    test("returns bundles", async () => {
      const { http } = fake(200, { attestations: [{ bundle: { a: 1 } }] });
      expect(await gh(http).attestations("o/r", "abc")).toEqual([{ a: 1 }]);
    });

    test.each([403, 429, 500, 502])("%i is an error, not 'none'", async (s) => {
      const { http } = fake(s, {});
      await expect(gh(http).attestations("o/r", "abc")).rejects.toThrow();
    });

    test("an entry without an inline bundle is an error, not 'none'", async () => {
      const { http } = fake(200, { attestations: [{ bundle: null }] });
      await expect(gh(http).attestations("o/r", "abc")).rejects.toThrow();
    });
  });

  test("revalidates with the ETag and reuses the cached body on 304", async () => {
    const seen: (string | undefined)[] = [];
    const http: Http = async (_url, headers) => {
      seen.push(headers["If-None-Match"]);
      return seen.length === 1
        ? {
            status: 200,
            headers: { etag: '"v1"' } as Record<string, string>,
            body: new TextEncoder().encode("[]"),
          }
        : { status: 304, headers: {}, body: new Uint8Array() };
    };
    const client = gh(http);
    await client.releases("o/r");
    expect(await client.releases("o/r")).toEqual([]);
    expect(seen).toEqual([undefined, '"v1"']);
  });
});

describe("the cache of answers", () => {
  /** Answers 200 with a body of `size` characters and ETag "url", or 304 when asked with it. */
  function server(size = 10) {
    const asked: { url: string; etag?: string }[] = [];
    const http: Http = async (url, headers) => {
      const etag = headers["If-None-Match"];
      asked.push({ url, ...(etag && { etag }) });
      if (etag === `"${url}"`) {
        return {
          status: 304,
          headers: {} as Record<string, string>,
          body: new Uint8Array(),
        };
      }
      const body = url.includes("/compare/")
        ? { files: [{ filename: "x".repeat(size), status: "modified" }] }
        : [];
      return {
        status: 200,
        headers: { etag: `"${url}"` },
        body: new TextEncoder().encode(JSON.stringify(body)),
      };
    };
    return { http, asked, revalidated: () => asked.filter((a) => a.etag) };
  }

  const url = (repo: string) =>
    `https://api.github.com/repos/${repo}/releases?per_page=100`;

  test("keeps what was made of the answer, shared between calls", async () => {
    const client = gh(server().http);
    const first = await client.releases("o/r");
    expect(await client.releases("o/r")).toBe(first);
  });

  test("does not keep source comparisons", async () => {
    const { http, revalidated } = server();
    const client = gh(http);
    await client.compare("o/r", "1.0.0", "1.1.0");
    await client.compare("o/r", "1.0.0", "1.1.0");
    expect(revalidated()).toEqual([]);
  });

  test("past its limit, drops the least recently used", async () => {
    const { http, revalidated } = server();
    const client = gh(http);
    // An empty release list is "[]": two characters.
    client.cacheLimit = 4;
    await client.releases("a/r");
    await client.releases("b/r");
    await client.releases("a/r"); // a is now the most recent
    await client.releases("c/r"); // so b goes
    await client.releases("a/r");
    await client.releases("b/r");
    expect(revalidated().map((a) => a.url)).toEqual([url("a/r"), url("a/r")]);
  });

  test("an answer larger than the limit is not kept", async () => {
    const { http, revalidated } = server();
    const client = gh(http);
    client.cacheLimit = 1;
    await client.releases("o/r");
    await client.releases("o/r");
    expect(revalidated()).toEqual([]);
  });

  test("an answer that cannot be used is not kept", async () => {
    const asked: (string | undefined)[] = [];
    const http: Http = async (_url, headers) => {
      asked.push(headers["If-None-Match"]);
      return {
        status: 200,
        headers: { etag: '"e"' },
        body: new TextEncoder().encode(
          JSON.stringify({ attestations: [{ bundle: null }] }),
        ),
      };
    };
    const client = gh(http);
    await expect(client.attestations("o/r", "aa")).rejects.toThrow();
    await expect(client.attestations("o/r", "aa")).rejects.toThrow();
    expect(asked).toEqual([undefined, undefined]);
  });
});

describe("after GitHub says we are rate limited", () => {
  const T0 = Date.parse("2026-06-30T12:00:00Z");
  const SECOND = 1000;
  const HOUR = 3600 * SECOND;
  afterEach(() => {
    setSystemTime();
  });

  async function limited(status: number, headers: Record<string, string>) {
    setSystemTime(new Date(T0));
    let token: string | null = null;
    let calls = 0;
    let response = { status, headers };
    const client = new GitHub(
      async () => {
        calls++;
        return { ...response, body: new TextEncoder().encode("[]") };
      },
      () => token,
    );
    await expect(client.releases("o/r")).rejects.toThrow(RateLimitError);
    response = { status: 200, headers: {} };
    calls = 0;
    return {
      client,
      useToken: (value: string) => {
        token = value;
      },
      requestsAt: async (ms: number) => {
        setSystemTime(new Date(T0 + ms));
        calls = 0;
        await client.releases("o/r").catch(() => undefined);
        return calls;
      },
    };
  }

  test.each<[string, number, Record<string, string>, number]>([
    ["retry-after", 403, { "retry-after": "120" }, 120 * SECOND],
    [
      "x-ratelimit-reset",
      403,
      {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(T0 / SECOND + 1800),
      },
      1800 * SECOND,
    ],
    ["a minute, when GitHub does not say", 429, {}, 60 * SECOND],
    ["an hour at most", 429, { "retry-after": "999999" }, HOUR],
  ])("no request is made for %s", async (_name, status, headers, wait) => {
    const { requestsAt } = await limited(status, headers);
    expect(await requestsAt(wait - 1)).toBe(0);
    expect(await requestsAt(wait)).toBe(1);
  });

  test("a call refused locally still counts as rate limited", async () => {
    const { client } = await limited(429, {});
    await expect(client.releases("o/r")).rejects.toThrow(RateLimitError);
    expect(client.rateLimits).toBe(2);
  });

  test("says until when", async () => {
    const { client } = await limited(429, { "retry-after": "120" });
    expect(client.blockedUntil()).toBe(T0 + 120 * SECOND);
  });

  describe.each<[string, string | null, string]>([
    [
      "without a token",
      null,
      "GitHub API rate limit reached. Add a token in Airlock's settings for a much higher limit.",
    ],
    [
      "with a token",
      "t",
      "GitHub API rate limit reached. Airlock will be able to check again once it resets.",
    ],
  ])("%s", (_name, token, message) => {
    test("the message fits, from GitHub's answer and from the cooldown", async () => {
      const client = gh(fake(429, {}).http, token);
      await expect(client.releases("o/r")).rejects.toThrow(message);
      await expect(client.releases("o/r")).rejects.toThrow(message);
    });
  });

  test("adding a token is not held back by the limit on anonymous requests", async () => {
    const { useToken, requestsAt } = await limited(429, {});
    useToken("fresh");
    expect(await requestsAt(0)).toBe(1);
  });
});
