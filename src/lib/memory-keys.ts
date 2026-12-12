import { execFileSync } from "node:child_process";

/**
 * Scoped Typesense keys for the support memory commands. Each key is limited to
 * the `support_memory` collection. There is deliberately no fallback to the
 * cluster admin key: a leaked admin key can drop or rewrite every collection.
 */
export const MEMORY_KEY_SECRETS = {
  search: "ai-hero::typesense_memory_search_key",
  write: "ai-hero::typesense_memory_write_key",
} as const;

export type MemoryKeyPurpose = keyof typeof MEMORY_KEY_SECRETS;

/** Leases one secret by name; returns the value, or null when unavailable. */
export type SecretLease = (secretName: string) => string | null;

export const leaseWithSecretsCli: SecretLease = (secretName) => {
  try {
    const value = execFileSync("secrets", ["lease", secretName, "--ttl", "15m"], {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
};

export type MemoryKeyResult =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly secret: string; readonly message: string; readonly fix: string };

export const resolveMemoryKey = (
  purpose: MemoryKeyPurpose,
  lease: SecretLease = leaseWithSecretsCli,
): MemoryKeyResult => {
  const secret = MEMORY_KEY_SECRETS[purpose];
  const key = lease(secret);
  if (key) return { ok: true, key };
  return {
    ok: false,
    secret,
    message: `missing scoped Typesense key ${secret}`,
    fix: `Ask Lockjaw (secret-cell/secret-desk) to mint ${secret}, scoped to the support_memory collection. If it already exists, check the secrets daemon is running: nohup secrets serve &`,
  };
};
