import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { BroadcastDefaults, KitConfig, KitHomeConfig } from "./types";

const defaultConfigPath = () => join(homedir(), ".config", "kit-cli", "config.json");
const defaultProjectConfigPath = () => join(process.cwd(), ".kit", "config.json");
const defaultKitHomeConfigPath = () => join(homedir(), ".kit", "config.json");

export const defaultConfig = (): KitConfig => ({
  oauth: {},
});

export const getConfigPath = () => process.env.KIT_CONFIG_PATH ?? defaultConfigPath();
export const getProjectConfigPath = () =>
  process.env.KIT_PROJECT_CONFIG_PATH ?? defaultProjectConfigPath();
export const getKitHomeConfigPath = () =>
  process.env.KIT_HOME_CONFIG_PATH ?? defaultKitHomeConfigPath();

const readConfigFile = async (path: string): Promise<Partial<KitConfig>> => {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as Partial<KitConfig>;
  } catch {
    return {};
  }
};

const mergeConfig = (...configs: Array<Partial<KitConfig>>): KitConfig => {
  const merged: KitConfig = defaultConfig();

  for (const config of configs) {
    Object.assign(merged, config);
    if (config.oauth) merged.oauth = { ...merged.oauth, ...config.oauth };
    if (config.accounts) {
      merged.accounts = {
        ...merged.accounts,
        ...config.accounts,
      };
    }
  }

  return merged;
};

// The user config holds the Kit API key, so only the owner may read it.
const CONFIG_FILE_MODE = 0o600;
const CONFIG_DIR_MODE = 0o700;

type ModeLog = (line: string) => void;

export type ModeDeps = {
  readonly chmod?: (path: string, mode: number) => Promise<void>;
  readonly log?: ModeLog;
};

const stderrLog: ModeLog = (line) => process.stderr.write(`${line}\n`);

// One warning per path per process when a chmod fails.
const warnedPaths = new Set<string>();

const formatMode = (mode: number) => mode.toString(8).padStart(4, "0");

/**
 * Remove group and other access from `path`. A failed chmod (EPERM, EROFS)
 * warns once and never throws, so the CLI keeps working.
 */
const tightenMode = async (
  path: string,
  wanted: number,
  deps: ModeDeps = {},
): Promise<"unchanged" | "tightened" | "failed"> => {
  const log = deps.log ?? stderrLog;
  let mode: number;
  try {
    mode = (await stat(path)).mode & 0o777;
  } catch {
    return "unchanged";
  }
  if ((mode & 0o077) === 0) return "unchanged";
  try {
    await (deps.chmod ?? chmod)(path, wanted);
  } catch (error) {
    if (!warnedPaths.has(path)) {
      warnedPaths.add(path);
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      log(
        `kit: warning: could not tighten ${path} from ${formatMode(mode)} to ${formatMode(wanted)} (${code}); it holds your Kit API key`,
      );
    }
    return "failed";
  }
  log(
    `kit: tightened ${path} from ${formatMode(mode)} to ${formatMode(wanted)} (it holds your Kit API key)`,
  );
  return "tightened";
};

/**
 * The directory to keep at 0700: only kit-cli's own default directory, never
 * the parent of a custom KIT_CONFIG_PATH (which may be shared, like $HOME).
 */
export const getOwnedConfigDir = () =>
  process.env.KIT_CONFIG_PATH ? undefined : dirname(defaultConfigPath());

/**
 * Tighten an existing config directory and file that group or other users can
 * access. Returns true when the file mode was changed.
 */
export const migrateConfigFileMode = async (
  path: string,
  deps: ModeDeps & { readonly dir?: string } = {},
): Promise<boolean> => {
  if (deps.dir) await tightenMode(deps.dir, CONFIG_DIR_MODE, deps);
  return (await tightenMode(path, CONFIG_FILE_MODE, deps)) === "tightened";
};

export const loadConfig = async (): Promise<KitConfig> => {
  const configPath = getConfigPath();
  await migrateConfigFileMode(configPath, { dir: getOwnedConfigDir() });
  const userConfig = await readConfigFile(configPath);
  const projectConfig = await readConfigFile(getProjectConfigPath());
  return mergeConfig(userConfig, projectConfig);
};

export const loadKitHomeConfig = async (): Promise<KitHomeConfig> => {
  try {
    const raw = await readFile(getKitHomeConfigPath(), "utf8");
    return JSON.parse(raw) as KitHomeConfig;
  } catch {
    return {};
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const mergeBroadcastDefaults = (body: unknown, defaults?: BroadcastDefaults) => {
  if (!(defaults && isRecord(body))) {
    return body;
  }

  const subscriberFilter = body.subscriber_filter;
  const mergedSubscriberFilter =
    subscriberFilter === undefined ||
    (Array.isArray(subscriberFilter) && subscriberFilter.length === 0)
      ? defaults.subscriberFilter
      : subscriberFilter;

  const merged: Record<string, unknown> = {
    ...body,
  };

  if (merged.email_template_id === undefined && defaults.templateId !== undefined) {
    merged.email_template_id = defaults.templateId;
  }

  if (merged.email_address === undefined && defaults.fromAddress !== undefined) {
    merged.email_address = defaults.fromAddress;
  }

  if (mergedSubscriberFilter !== undefined) {
    merged.subscriber_filter = mergedSubscriberFilter;
  }

  return merged;
};

export const resolveBroadcastDefaults = async (accountId = process.env.KIT_ACCOUNT_ID) => {
  const config = await loadKitHomeConfig();
  const selectedAccountId = accountId ?? config.defaultAccount;
  if (!selectedAccountId) {
    return undefined;
  }

  return config.accounts?.[selectedAccountId]?.broadcastDefaults satisfies
    | BroadcastDefaults
    | undefined;
};

export const getEffectiveBroadcastDefaults = async (accountId = process.env.KIT_ACCOUNT_ID) => {
  const config = await loadKitHomeConfig();
  const selectedAccountId = accountId ?? config.defaultAccount;

  return {
    config_path: getKitHomeConfigPath(),
    selected_account_id: selectedAccountId ?? null,
    broadcast_defaults: selectedAccountId
      ? (config.accounts?.[selectedAccountId]?.broadcastDefaults ?? null)
      : null,
  };
};

export const saveConfig = async (config: KitConfig, deps: ModeDeps = {}) => {
  const configPath = getConfigPath();
  await mkdir(dirname(configPath), { recursive: true, mode: CONFIG_DIR_MODE });
  // Tighten an existing file before writing, so the key never lands in a 0644
  // file. writeFile's mode covers a newly created file.
  await migrateConfigFileMode(configPath, { ...deps, dir: getOwnedConfigDir() });
  await writeFile(configPath, JSON.stringify(config, null, 2), { mode: CONFIG_FILE_MODE });
};

export const saveProjectConfig = async (config: Pick<KitConfig, "currentKitAccount">) => {
  const configPath = getProjectConfigPath();
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, JSON.stringify(config, null, 2));
};

export const resolveKitAccountId = (
  config: KitConfig,
  accountOrAlias?: string,
): string | undefined => {
  const requested = accountOrAlias ?? process.env.KIT_ACCOUNT_ID ?? config.currentKitAccount;
  if (!requested) return undefined;

  if (config.accounts?.[requested]) return requested;

  const match = Object.entries(config.accounts ?? {}).find(([, account]) =>
    account.aliases?.includes(requested),
  );

  return match?.[0] ?? requested;
};

export const setCurrentKitAccount = async (accountOrAlias: string) => {
  const config = await loadConfig();
  const resolved = resolveKitAccountId(config, accountOrAlias) ?? accountOrAlias;
  config.currentKitAccount = resolved;
  await saveConfig(config);
  return { config, resolved };
};

export const upsertKitAccount = async (account: {
  id: string;
  aliases?: string[];
  name?: string;
  email?: string;
  accountId?: number;
}) => {
  const config = await loadConfig();
  config.accounts = config.accounts ?? {};
  config.accounts[account.id] = {
    ...config.accounts[account.id],
    ...account,
    aliases: Array.from(new Set(account.aliases ?? config.accounts[account.id]?.aliases ?? [])),
  };
  if (!config.currentKitAccount) config.currentKitAccount = account.id;
  await saveConfig(config);
  return config;
};
