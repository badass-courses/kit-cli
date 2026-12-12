import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultConfig,
  getEffectiveBroadcastDefaults,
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

describe("config file mode", () => {
  test("saveConfig writes the file 0600 and creates its directory 0700", async () => {
    const { directory, configPath } = await tempConfigPaths();
    process.env.KIT_CONFIG_PATH = configPath;

    await saveConfig({ ...defaultConfig(), apiKey: "kit-test-key" });

    expect(await modeOf(configPath)).toBe(0o600);
    expect(await modeOf(join(directory, "nested"))).toBe(0o700);
  });

  test("saveConfig tightens an existing 0644 file", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeFile(configPath, "{}");
    await chmod(configPath, 0o644);
    process.env.KIT_CONFIG_PATH = configPath;

    await saveConfig(defaultConfig());

    expect(await modeOf(configPath)).toBe(0o600);
  });

  test("loadConfig migrates a 0644 file to 0600 and says so once on stderr", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeFile(configPath, JSON.stringify({ oauth: {} }));
    await chmod(configPath, 0o644);
    process.env.KIT_CONFIG_PATH = configPath;

    const lines: string[] = [];
    const originalWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      await loadConfig();
      await loadConfig();
    } finally {
      process.stderr.write = originalWrite;
    }

    expect(await modeOf(configPath)).toBe(0o600);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("0644 to 0600");
    expect(await readFile(configPath, "utf8")).toBe(JSON.stringify({ oauth: {} }));
  });

  test("migrateConfigFileMode leaves a 0600 file and a missing file alone", async () => {
    const { directory } = await tempConfigPaths();
    const configPath = join(directory, "config.json");
    await writeFile(configPath, "{}");
    await chmod(configPath, 0o600);
    const lines: string[] = [];

    expect(await migrateConfigFileMode(configPath, (line) => lines.push(line))).toBe(false);
    expect(
      await migrateConfigFileMode(join(directory, "missing.json"), (line) => lines.push(line)),
    ).toBe(false);
    expect(lines).toEqual([]);
  });
});
