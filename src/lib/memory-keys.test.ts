import { describe, expect, test } from "bun:test";
import { MEMORY_KEY_SECRETS, resolveMemoryKey, type SecretLease } from "./memory-keys";

const recordingLease = (values: Record<string, string>) => {
  const asked: string[] = [];
  const lease: SecretLease = (name) => {
    asked.push(name);
    return values[name] ?? null;
  };
  return { asked, lease };
};

describe("resolveMemoryKey", () => {
  test("recall leases only the search-scoped key", () => {
    const { asked, lease } = recordingLease({ [MEMORY_KEY_SECRETS.search]: "search-key" });
    expect(resolveMemoryKey("search", lease)).toEqual({ ok: true, key: "search-key" });
    expect(asked).toEqual(["ai-hero::typesense_memory_search_key"]);
  });

  test("store leases only the write-scoped key", () => {
    const { asked, lease } = recordingLease({ [MEMORY_KEY_SECRETS.write]: "write-key" });
    expect(resolveMemoryKey("write", lease)).toEqual({ ok: true, key: "write-key" });
    expect(asked).toEqual(["ai-hero::typesense_memory_write_key"]);
  });

  test("a missing scoped key fails, names the secret and Lockjaw, and never falls back", () => {
    // This lease would hand out any other secret, so a fallback would succeed.
    const asked: string[] = [];
    const lease: SecretLease = (name) => {
      asked.push(name);
      return name === MEMORY_KEY_SECRETS.write ? null : "some-other-key";
    };
    const result = resolveMemoryKey("write", lease);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.secret).toBe("ai-hero::typesense_memory_write_key");
    expect(result.message).toContain("ai-hero::typesense_memory_write_key");
    expect(result.fix).toContain("Lockjaw (secret-cell/secret-desk)");
    expect(asked).toEqual(["ai-hero::typesense_memory_write_key"]);
  });
});
