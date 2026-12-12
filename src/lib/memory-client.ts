import { Effect } from "effect";
import { MEMORY_KEY_SECRETS, type MemoryKeyPurpose } from "./memory-keys";

export const TYPESENSE_HOST = "ibtv3lrk986pagomp-1.a1.typesense.net";
export const MEMORY_COLLECTION = "support_memory";

export const memoryRecallPath = (opts: {
  query: string;
  perPage: number;
  category?: string;
  semantic: boolean;
}) => {
  const filterParts = ["write_verdict:=allow", "stale:=false"];
  if (opts.category) filterParts.push(`category:=${opts.category}`);

  const params = new URLSearchParams({
    q: opts.query,
    query_by: opts.semantic ? "embedding,observation" : "observation",
    exclude_fields: "embedding",
    filter_by: filterParts.join("&&"),
    per_page: String(opts.perPage),
    prefix: "false",
  });
  if (opts.semantic) params.set("vector_query", "embedding:([], alpha: 0.6)");
  return `/collections/${MEMORY_COLLECTION}/documents/search?${params}`;
};

// The search-scoped key cannot read collection metadata, so status counts
// documents from an unfiltered search's `found`.
export const MEMORY_STATUS_PATH = `/collections/${MEMORY_COLLECTION}/documents/search?q=*&query_by=observation&facet_by=category,write_verdict&per_page=0&exclude_fields=embedding`;

export const MEMORY_STORE_PATH = `/collections/${MEMORY_COLLECTION}/documents`;

export class TypesenseHttpError {
  readonly _tag = "TypesenseHttpError";
  constructor(
    readonly status: number,
    readonly code: "TYPESENSE_AUTH" | "TYPESENSE_HTTP",
    readonly message: string,
    readonly fix: string,
  ) {}
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Call Typesense with a scoped memory key. A non-2xx status fails instead of
 * resolving, so a rejected key never reads as an empty collection.
 */
export const typesenseFetch = (
  path: string,
  key: string,
  purpose: MemoryKeyPurpose,
  init?: RequestInit,
  fetchImpl: FetchLike = fetch,
): Effect.Effect<Record<string, unknown>, TypesenseHttpError> =>
  Effect.flatMap(
    Effect.promise(() =>
      fetchImpl(`https://${TYPESENSE_HOST}${path}`, {
        ...init,
        headers: { "X-TYPESENSE-API-KEY": key, ...init?.headers },
      }),
    ),
    (response) => {
      if (response.ok) {
        return Effect.promise(() => response.json() as Promise<Record<string, unknown>>);
      }
      const secret = MEMORY_KEY_SECRETS[purpose];
      const auth = response.status === 401 || response.status === 403;
      return Effect.fail(
        new TypesenseHttpError(
          response.status,
          auth ? "TYPESENSE_AUTH" : "TYPESENSE_HTTP",
          `Typesense returned HTTP ${response.status} for ${MEMORY_COLLECTION}`,
          auth
            ? `Check that ${secret} is valid and scoped to ${MEMORY_COLLECTION}; Lockjaw (secret-cell/secret-desk) mints it.`
            : `Typesense request failed with ${secret}; retry, then check the cluster.`,
        ),
      );
    },
  );
