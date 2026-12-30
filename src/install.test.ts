import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const installer = join(import.meta.dir, "..", "install.sh");
const releases = "https://github.com/badass-courses/kit-cli/releases";
const tag = "v9.9.9";
const binary = "new kit binary\n";
const oldBinary = "old kit binary\n";
const hashOf = (contents: string) => createHash("sha256").update(contents).digest("hex");
const goodHash = hashOf(binary);
const otherHash = hashOf("something else\n");

// Serves $STUB_RELEASES/<tag>/<file> and logs every URL. Anything else is a 404.
const curlStub = `#!/bin/bash
out="" format="" url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -w) format="$2"; shift ;;
    https://*) url="$1" ;;
  esac
  shift
done
echo "$url" >> "$STUB_LOG"
if [ "$url" = "${releases}/latest" ] && [ "$format" = "%{url_effective}" ]; then
  printf '%s' "$STUB_LATEST_URL"
  exit 0
fi
file="$STUB_RELEASES/\${url#${releases}/download/}"
[ -f "$file" ] || { echo "curl: (22) 404" >&2; exit 22; }
cat "$file" > "$out"
`;

const unameStub = `#!/bin/bash
case "$1" in
  -s) echo "$STUB_OS" ;;
  -m) echo "$STUB_ARCH" ;;
esac
`;

let root: string;
let bin: string;
let installDir: string;

const executable = (path: string, contents: string) => writeFile(path, contents, { mode: 0o755 });

const addHashTool = async (name: "sha256sum" | "shasum") => {
  const sha256sum = Bun.which("sha256sum");
  const command = sha256sum ? `"${sha256sum}"` : `"${Bun.which("shasum")}" -a 256`;
  const checkArgs = name === "shasum" ? `[ "$*" = "-a 256" ] || exit 64\n` : "";
  await executable(join(bin, name), `#!/bin/bash\n${checkArgs}exec ${command}\n`);
};

const publish = async (sums: string | null, asset = "kit-linux-x64") => {
  const directory = join(root, "releases", tag);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, asset), binary);
  if (sums !== null) {
    await writeFile(join(directory, "SHA256SUMS"), sums);
  }
};

const install = async (env: Record<string, string> = {}) => {
  // PATH holds only the stubs and linked tools, so the real curl is unreachable.
  const child = Bun.spawn([Bun.which("bash") ?? "/bin/bash", installer], {
    env: {
      HOME: root,
      PATH: bin,
      TMPDIR: root,
      INSTALL_DIR: installDir,
      KIT_CLI_VERSION: tag,
      STUB_ARCH: "x86_64",
      STUB_LATEST_URL: `${releases}/tag/${tag}`,
      STUB_LOG: join(root, "curl.log"),
      STUB_OS: "Linux",
      STUB_RELEASES: join(root, "releases"),
      ...env,
    },
    stderr: "pipe",
    stdout: "ignore",
  });
  const stderr = await new Response(child.stderr).text();
  return { exitCode: await child.exited, stderr };
};

const requestedUrls = async () =>
  (await readFile(join(root, "curl.log"), "utf8")).trim().split("\n");

const expectInstalled = async (result: { exitCode: number; stderr: string }) => {
  expect(result.stderr).not.toContain("error:");
  expect(result.exitCode).toBe(0);
  const kit = join(installDir, "kit");
  expect(await readFile(kit, "utf8")).toBe(binary);
  expect((await stat(kit)).mode & 0o111).not.toBe(0);
  expect(await readlink(join(installDir, "kit-cli"))).toBe(kit);
};

const expectRefused = async (result: { exitCode: number; stderr: string }, message: string) => {
  expect(await readFile(join(installDir, "kit"), "utf8")).toBe(oldBinary);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain(message);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kit-install-test-"));
  bin = join(root, "bin");
  installDir = join(root, "install");
  await mkdir(bin);
  await mkdir(installDir);
  await writeFile(join(installDir, "kit"), oldBinary);
  await executable(join(bin, "curl"), curlStub);
  await executable(join(bin, "uname"), unameStub);
  for (const tool of ["cat", "chmod", "ln", "mkdir", "mktemp", "mv", "rm", "tr"]) {
    const path = Bun.which(tool);
    if (!path) {
      throw new Error(`${tool} is required to run this test`);
    }
    await symlink(path, join(bin, tool));
  }
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("install.sh", () => {
  test("installs a matching binary listed with the release/ prefix", async () => {
    await addHashTool("sha256sum");
    await publish(`${otherHash}  release/kit-cli-linux-x64\n${goodHash}  release/kit-linux-x64\n`);
    await expectInstalled(await install());
  });

  test("installs a matching binary listed without the prefix or a final newline", async () => {
    await addHashTool("sha256sum");
    await publish(`${goodHash}  kit-linux-x64`);
    await expectInstalled(await install());
  });

  test("uses shasum when sha256sum is missing", async () => {
    await addHashTool("shasum");
    await publish(`${goodHash}  release/kit-darwin-arm64\n`, "kit-darwin-arm64");
    await expectInstalled(await install({ STUB_OS: "Darwin", STUB_ARCH: "arm64" }));
  });

  test("resolves latest once and takes both files from that tag", async () => {
    await addHashTool("sha256sum");
    await publish(`${goodHash}  release/kit-linux-x64\n`);
    await expectInstalled(await install({ KIT_CLI_VERSION: "latest" }));
    expect(await requestedUrls()).toEqual([
      `${releases}/latest`,
      `${releases}/download/${tag}/SHA256SUMS`,
      `${releases}/download/${tag}/kit-linux-x64`,
    ]);
  });

  test("refuses when latest does not lead to a release tag", async () => {
    await addHashTool("sha256sum");
    await publish(`${goodHash}  release/kit-linux-x64\n`);
    await expectRefused(
      await install({ KIT_CLI_VERSION: "latest", STUB_LATEST_URL: releases }),
      "could not read a release tag",
    );
  });

  test("refuses a wrong hash", async () => {
    await addHashTool("sha256sum");
    await publish(`${otherHash}  release/kit-linux-x64\n`);
    await expectRefused(await install(), "checksum mismatch");
  });

  test("refuses when SHA256SUMS is missing", async () => {
    await addHashTool("sha256sum");
    await publish(null);
    await expectRefused(await install(), "could not download SHA256SUMS");
  });

  test("refuses when no line names the asset exactly", async () => {
    await addHashTool("sha256sum");
    await publish(
      [
        "release/kit-cli-linux-x64",
        "release/kit-linux-x64.old",
        "other/kit-linux-x64",
        "release/kit-linux-arm64",
      ]
        .map((name) => `${goodHash}  ${name}\n`)
        .join(""),
    );
    await expectRefused(await install(), "found 0");
  });

  test("refuses more than one line for the asset", async () => {
    await addHashTool("sha256sum");
    await publish(`${goodHash}  release/kit-linux-x64\n${goodHash}  kit-linux-x64\n`);
    await expectRefused(await install(), "found 2");
  });

  test("refuses a line without a full hash", async () => {
    await addHashTool("sha256sum");
    await publish(`${goodHash.slice(0, 63)}  release/kit-linux-x64\n`);
    await expectRefused(await install(), "is not a SHA-256 hash");
  });

  test("refuses when there is no hash tool", async () => {
    await publish(`${goodHash}  release/kit-linux-x64\n`);
    await expectRefused(await install(), "sha256sum or shasum is required");
  });
});
