import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  defaultConfig,
  getEffectiveBroadcastDefaults,
  getOwnedConfigDir,
  loadConfig,
  mergeBroadcastDefaults,
  migrateConfigFileMode,
  resolveBroadcastDefaults,
  saveConfig,
} from "./config";
import type { BroadcastDefaults } from "./types";

let tempPaths: string[] = [];

afterEach(async () => {
  delete process.env.KIT_HOME_CONFIG_PATH;
  delete process.env.KIT_ACCOUNT_ID;
  delete process.env.KIT_CONFIG_PATH;
  delete process.env.KIT_PROJECT_CONFIG_PATH;

  await Promise.all(
    tempPaths.map(async (path) => {
      await rm(path, { recursive: true, force: true });
    }),
  );
  tempPaths = [];
});

const writeKitHomeConfig = async (contents: object) => {
  const directory = await mkdtemp(join(tmpdir(), "kit-cli-test-"));
  const path = join(directory, "config.json");
  tempPaths.push(directory);
  await writeFile(path, JSON.stringify(contents, null, 2));
  process.env.KIT_HOME_CONFIG_PATH = path;
  return path;
};

describe("resolveBroadcastDefaults", () => {
  test("uses the default account from ~/.kit/config.json", async () => {
    const expected: BroadcastDefaults = {
      templateId: 4_389_070,
      templateName: "Example Site",
      fromAddress: "newsletter@example.com",
      subscriberFilter: [
        {
          none: [
            {
              type: "tag",
              ids: [8_244_351],
            },
          ],
        },
      ],
    };

    const configPath = await writeKitHomeConfig({
      defaultAccount: "totaltypescript-example-site",
      accounts: {
        "totaltypescript-example-site": {
          broadcastDefaults: expected,
        },
      },
    });

    expect(await resolveBroadcastDefaults()).toEqual(expected);
    expect(await getEffectiveBroadcastDefaults()).toEqual({
      config_path: configPath,
      selected_account_id: "totaltypescript-example-site",
      broadcast_defaults: expected,
    });
  });

  test("uses an explicit account override", async () => {
    const expected: BroadcastDefaults = {
      templateId: 99,
      fromAddress: "override@example.com",
    };

    await writeKitHomeConfig({
      defaultAccount: "default-account",
      accounts: {
        "default-account": {
          broadcastDefaults: {
            templateId: 1,
          },
        },
        override: {
          broadcastDefaults: expected,
        },
      },
    });

    expect(await resolveBroadcastDefaults("override")).toEqual(expected);
  });
});

describe("mergeBroadcastDefaults", () => {
  test("fills missing template, from address, and subscriber filter", () => {
    const merged = mergeBroadcastDefaults(
      {
        subject: "Hello!",
        public: false,
      },
      {
        templateId: 4_389_070,
        fromAddress: "newsletter@example.com",
        subscriberFilter: [
          {
            none: [
              {
                type: "tag",
                ids: [8_244_351],
              },
            ],
          },
        ],
      },
    );

    expect(merged).toEqual({
      subject: "Hello!",
      public: false,
      email_template_id: 4_389_070,
      email_address: "newsletter@example.com",
      subscriber_filter: [
        {
          none: [
            {
              type: "tag",
              ids: [8_244_351],
            },
          ],
        },
      ],
    });
  });

  test("preserves explicit values already present in the body", () => {
    const merged = mergeBroadcastDefaults(
      {
        email_template_id: 123,
        email_address: "custom@example.com",
        subscriber_filter: [{ all: [{ type: "segment", ids: [18] }] }],
      },
      {
        templateId: 4_389_070,
        fromAddress: "newsletter@example.com",
        subscriberFilter: [{ none: [{ type: "tag", ids: [8_244_351] }] }],
      },
    );

    expect(merged).toEqual({
      email_template_id: 123,
      email_address: "custom@example.com",
      subscriber_filter: [{ all: [{ type: "segment", ids: [18] }] }],
    });
  });

  test("treats an empty subscriber_filter array as missing and applies defaults", () => {
    const merged = mergeBroadcastDefaults(
      {
        subscriber_filter: [],
      },
      {
        subscriberFilter: [{ none: [{ type: "tag", ids: [8_244_351] }] }],
      },
    );

    expect(merged).toEqual({
      subscriber_filter: [{ none: [{ type: "tag", ids: [8_244_351] }] }],
    });
  });
});

const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

const tempConfigPaths = async () => {
  const directory = await mkdtemp(join(tmpdir(), "kit-cli-test-"));
  tempPaths.push(directory);
  process.env.KIT_PROJECT_CONFIG_PATH = join(directory, "project", "config.json");
  return { directory, configPath: join(directory, "nested", "config.json") };
};

const writeConfigWithMode = async (path: string, contents: string, mode: number) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  await chmod(path, mode);
};

const captureStderr = async (run: () => Promise<unknown>) => {
  const lines: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await run();
  } finally {
    process.stderr.write = originalWrite;
  }
  return lines;
};

const failingChmod = async () => {
  throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
};

describe("config file mode", () => {
  test("saveConfig writes the file 0600 and creates its directory 0700", async () => {
    const { directory, configPath } = await tempConfigPaths();
    process.env.KIT_CONFIG_PATH = configPath;

    await saveConfig({ ...defaultConfig(), apiKey: "kit-test-key" });

    expect(await modeOf(configPath)).toBe(0o600);
    expect(await modeOf(join(directory, "nested"))).toBe(0o700);
  });

  test("saveConfig tightens an existing 0644 file before writing the key", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeConfigWithMode(configPath, "{}", 0o644);
    process.env.KIT_CONFIG_PATH = configPath;

    const seenAtChmod: string[] = [];
    await saveConfig(
      { ...defaultConfig(), apiKey: "kit-test-key" },
      {
        chmod: async (path, mode) => {
          seenAtChmod.push(await readFile(path, "utf8"));
          await chmod(path, mode);
        },
        log: () => {},
      },
    );

    expect(seenAtChmod).toEqual(["{}"]);
    expect(await modeOf(configPath)).toBe(0o600);
    expect(await readFile(configPath, "utf8")).toContain("kit-test-key");
  });

  test("loadConfig migrates a 0644 file to 0600 and says so once on stderr", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeConfigWithMode(configPath, JSON.stringify({ oauth: {} }), 0o644);
    process.env.KIT_CONFIG_PATH = configPath;

    const lines = await captureStderr(async () => {
      await loadConfig();
      await loadConfig();
    });

    expect(await modeOf(configPath)).toBe(0o600);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("0644 to 0600");
    expect(await readFile(configPath, "utf8")).toBe(JSON.stringify({ oauth: {} }));
  });

  test("only kit-cli's default config directory is kept at 0700", () => {
    delete process.env.KIT_CONFIG_PATH;
    expect(getOwnedConfigDir()).toBe(join(homedir(), ".config", "kit-cli"));
    process.env.KIT_CONFIG_PATH = "/somewhere/shared/config.json";
    expect(getOwnedConfigDir()).toBeUndefined();
  });

  test("migrateConfigFileMode tightens an existing config directory to 0700", async () => {
    const { directory } = await tempConfigPaths();
    const configDir = join(directory, "kit-cli");
    const configPath = join(configDir, "config.json");
    await writeConfigWithMode(configPath, "{}", 0o600);
    await chmod(configDir, 0o755);
    const lines: string[] = [];

    await migrateConfigFileMode(configPath, { dir: configDir, log: (line) => lines.push(line) });

    expect(await modeOf(configDir)).toBe(0o700);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("0755 to 0700");
  });

  test("a custom KIT_CONFIG_PATH never has its parent directory changed", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "shared", "config.json");
    await writeConfigWithMode(configPath, "{}", 0o600);
    await chmod(join(directory, "shared"), 0o755);
    process.env.KIT_CONFIG_PATH = configPath;

    await loadConfig();

    expect(await modeOf(join(directory, "shared"))).toBe(0o755);
  });

  test("a failed chmod warns once and the load carries on", async () => {
    const { directory } = await tempConfigPaths();
    const configDir = join(directory, "kit-cli");
    const configPath = join(configDir, "config.json");
    await writeConfigWithMode(configPath, JSON.stringify({ apiKey: "kit-test-key" }), 0o644);
    await chmod(configDir, 0o755);
    const lines: string[] = [];
    const deps = { dir: configDir, chmod: failingChmod, log: (line: string) => lines.push(line) };

    expect(await migrateConfigFileMode(configPath, deps)).toBe(false);
    expect(await migrateConfigFileMode(configPath, deps)).toBe(false);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(`could not tighten ${configDir}`);
    expect(lines[1]).toContain(`could not tighten ${configPath}`);
    expect(lines.join("\n")).toContain("EPERM");
    expect(await modeOf(configPath)).toBe(0o644);
  });

  test("saveConfig still writes when the pre-write chmod fails", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeConfigWithMode(configPath, "{}", 0o644);
    process.env.KIT_CONFIG_PATH = configPath;
    const lines: string[] = [];

    await saveConfig(
      { ...defaultConfig(), apiKey: "kit-test-key" },
      { chmod: failingChmod, log: (line) => lines.push(line) },
    );

    expect(await readFile(configPath, "utf8")).toContain("kit-test-key");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("EPERM");
  });

  test("migrateConfigFileMode leaves a 0600 file and a missing file alone", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeConfigWithMode(configPath, "{}", 0o600);
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);

    expect(await migrateConfigFileMode(configPath, { log })).toBe(false);
    expect(await migrateConfigFileMode(join(directory, "missing.json"), { log })).toBe(false);
    expect(lines).toEqual([]);
  });
});
