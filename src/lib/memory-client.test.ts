import { describe, expect, test } from "bun:test";
import { Effect, Either } from "effect";
import {
  type FetchLike,
  MEMORY_STATUS_PATH,
  MEMORY_STORE_PATH,
  memoryRecallPath,
  TypesenseHttpError,
  typesenseFetch,
} from "./memory-client";

const respondWith = (status: number, body: unknown = {}) => {
  const calls: Array<{ url: string; key: string | null }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, key: new Headers(init?.headers).get("X-TYPESENSE-API-KEY") });
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
};

const recallPath = memoryRecallPath({ query: "refund", perPage: 5, semantic: false });

const run = (path: string, purpose: "search" | "write", fetchImpl: FetchLike) =>
  Effect.runPromise(
    Effect.either(typesenseFetch(path, "scoped-key", purpose, undefined, fetchImpl)),
  );

describe("typesenseFetch", () => {
  for (const [name, path] of [
    ["memory status", MEMORY_STATUS_PATH],
    ["memory recall", recallPath],
  ] as const) {
    test(`${name} fails on a 401 instead of reporting empty results`, async () => {
      const { calls, fetchImpl } = respondWith(401, {
        message: "Forbidden - a valid key is required",
      });

      const result = await run(path, "search", fetchImpl);

      expect(Either.isLeft(result)).toBe(true);
      if (Either.isRight(result)) return;
      expect(result.left).toBeInstanceOf(TypesenseHttpError);
      expect(result.left.status).toBe(401);
      expect(result.left.code).toBe("TYPESENSE_AUTH");
      expect(result.left.message).toContain("401");
      expect(result.left.fix).toContain("ai-hero::typesense_memory_search_key");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toContain("/collections/support_memory/documents/search?");
    });
  }

  test("store points a 403 at the write-scoped secret", async () => {
    const { fetchImpl } = respondWith(403);

    const result = await run(MEMORY_STORE_PATH, "write", fetchImpl);

    expect(Either.isLeft(result)).toBe(true);
    if (Either.isRight(result)) return;
    expect(result.left.status).toBe(403);
    expect(result.left.fix).toContain("ai-hero::typesense_memory_write_key");
  });

  test("a 500 fails as an HTTP error, not an auth error", async () => {
    const { fetchImpl } = respondWith(500);

    const result = await run(MEMORY_STATUS_PATH, "search", fetchImpl);

    expect(Either.isLeft(result)).toBe(true);
    if (Either.isRight(result)) return;
    expect(result.left.code).toBe("TYPESENSE_HTTP");
    expect(result.left.status).toBe(500);
  });

  test("a 200 returns the body and sends the scoped key", async () => {
    const { calls, fetchImpl } = respondWith(200, { found: 3, hits: [] });

    const result = await run(MEMORY_STATUS_PATH, "search", fetchImpl);

    expect(result).toEqual(Either.right({ found: 3, hits: [] }));
    expect(calls[0]?.key).toBe("scoped-key");
  });
});
