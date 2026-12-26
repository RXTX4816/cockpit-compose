import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockSpawn } from "../test/setup";
import { mockProcess } from "../test/helpers";

// Which engine is selected, and what file ownership would answer for a path.
const rights = vi.hoisted(() => ({ rootless: false, owner: undefined as "try" | undefined }));
vi.mock("./cockpit", async (importOriginal) => ({
  ...await importOriginal<typeof import("./cockpit")>(),
  isRootlessMode: () => rights.rootless,
  socketSuperuser: () => (rights.rootless ? undefined : "try"),
  composeFileSuperuser: vi.fn(async () => rights.owner),
}));

const mockReplace = vi.fn().mockResolvedValue(undefined);
const mockRead = vi.fn();
const mockFileHandle = { replace: mockReplace, read: mockRead };
const mockCockpitFile = vi.fn().mockReturnValue(mockFileHandle);

// Cockpit resolves read() with two values: the content and the version tag.
const readResult = (content: string | null, tag: string) => ({
  then: (ok: (content: string | null, tag: string) => unknown) => Promise.resolve().then(() => ok(content, tag)),
});

const argvs = () => mockSpawn.mock.calls.map(c => c[0] as string[]);
const superusers = () => mockSpawn.mock.calls.map(c => (c[1] as { superuser?: string }).superuser);

// Commands that work only for the given side: "root" is a root-only folder, "user" one that root
// cannot enter (NFS with root_squash), "nobody" what a root-only folder is with admin access off.
function onlyFor(who: "root" | "user" | "nobody", out: string) {
  mockSpawn.mockImplementation((_argv: string[], opts: { superuser?: string }) => {
    const asRoot = opts.superuser === "try";
    const ok = who !== "nobody" && asRoot === (who === "root");
    return ok ? mockProcess(out) : mockProcess("", asRoot ? "denied to admin" : "denied to user");
  });
}

beforeEach(() => {
  rights.rootless = false;
  rights.owner = undefined;
  mockSpawn.mockReset();
  mockReplace.mockReset().mockResolvedValue(undefined);
  // Fails by default so existing cat-spawn-based tests (which only configure mockSpawn) keep
  // exercising the fallback path unaffected — readComposeFile() now tries cockpit.file() first.
  mockRead.mockReset().mockRejectedValue(new Error("cockpit.file not mocked in this test"));
  mockCockpitFile.mockReset().mockReturnValue(mockFileHandle);
  vi.stubGlobal("cockpit", { spawn: mockSpawn, file: mockCockpitFile });
});

describe("readComposeFile", () => {
  it("reads via cockpit.file() and skips spawning entirely on success", async () => {
    const { readComposeFile } = await import("./files");
    mockRead.mockResolvedValue("content");
    const content = await readComposeFile("/path/compose.yml");
    expect(content).toBe("content");
    expect(mockCockpitFile).toHaveBeenCalledWith("/path/compose.yml", { superuser: "try" });
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("rejects (does not resolve empty) when cockpit.file() reports the file missing", async () => {
    const { readComposeFile } = await import("./files");
    mockRead.mockResolvedValue(null); // cockpit.file()'s read() resolves null on ENOENT
    // Lazy: readComposeFile() takes an async hop (the cockpit.file() attempt) before this
    // fallback spawn, so an eagerly-created mockProcess would resolve before proc.stream() is
    // registered — see the identical fix already applied elsewhere for this same race.
    mockSpawn.mockImplementation(() => mockProcess("", "No such file or directory"));
    await expect(readComposeFile("/path/missing.yml")).rejects.toThrow();
  });

  it("falls back to spawning cat when cockpit.file() fails", async () => {
    const { readComposeFile } = await import("./files");
    mockRead.mockRejectedValue(new Error("access denied"));
    mockSpawn.mockImplementation(() => mockProcess("content"));
    const content = await readComposeFile("/path/compose.yml");
    expect(content).toBe("content");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["cat", "/path/compose.yml"]);
  });
});

describe("saveComposeFile", () => {
  it("calls cockpit.file().replace() without superuser when not provided", async () => {
    const { saveComposeFile } = await import("./files");
    mockRead.mockReturnValue(readResult("old", "1:42"));
    await saveComposeFile("/path/compose.yml", "services:\n  web:\n");
    expect(mockCockpitFile).toHaveBeenCalledWith("/path/compose.yml", undefined);
    // Without the tag Cockpit resets the file's mode to 0644.
    expect(mockReplace).toHaveBeenCalledWith("services:\n  web:\n", "1:42");
  });

  it("does not write when the current version cannot be read", async () => {
    const { saveComposeFile } = await import("./files");
    mockRead.mockRejectedValue(new Error("denied"));
    await expect(saveComposeFile("/path/compose.yml", "x")).rejects.toThrow("denied");
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("passes superuser: try when provided", async () => {
    const { saveComposeFile } = await import("./files");
    mockRead.mockReturnValue(readResult("old", "1:42"));
    await saveComposeFile("/path/compose.yml", "services:\n  web:\n", "try");
    expect(mockCockpitFile).toHaveBeenCalledWith("/path/compose.yml", { superuser: "try" });
  });
});

describe("saveSnapshot", () => {
  it("writes snapshot file with timestamp suffix and returns Snapshot", async () => {
    const { saveSnapshot } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess(""));
    mockRead.mockReturnValue(readResult("", "1:7"));
    const before = Date.now();
    const snap = await saveSnapshot("/path/compose.yml", "content");
    const after = Date.now();
    expect(snap.path).toMatch(/\/path\/compose\.yml\.snapshot\.\d+/);
    expect(snap.timestamp).toBeGreaterThanOrEqual(before);
    expect(snap.timestamp).toBeLessThanOrEqual(after);
    expect(snap.name).toBeTruthy();
    // Created with the compose file's mode before any content goes in, and kept that way.
    expect(argvs()).toEqual([["cp", "--attributes-only", "--preserve=mode", "--", "/path/compose.yml", snap.path]]);
    expect(mockSpawn.mock.invocationCallOrder[0]).toBeLessThan(mockReplace.mock.invocationCallOrder[0]);
    expect(mockReplace).toHaveBeenCalledWith("content", "1:7");
  });
});

describe("listSnapshots", () => {
  it("spawns find in the directory for .snapshot.* files", async () => {
    const { listSnapshots } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    listSnapshots("/path/to/compose.yml");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("find");
    expect(args).toContain("/path/to");
    expect(args.some(a => a.includes("compose.yml.snapshot.*"))).toBe(true);
  });
});

describe("restoreSnapshot", () => {
  it("returns the content of the snapshot file", async () => {
    const { restoreSnapshot } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess("restored content"));
    const content = await restoreSnapshot("/path/compose.yml.snapshot.123");
    expect(content).toBe("restored content");
  });
});

describe("deleteSnapshot", () => {
  it("spawns rm on the snapshot path", async () => {
    const { deleteSnapshot } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    await deleteSnapshot("/path/compose.yml.snapshot.123");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["rm", "/path/compose.yml.snapshot.123"]);
  });
});

describe("findComposeFiles", () => {
  it("spawns find with maxdepth 2 on the given directory", async () => {
    const { findComposeFiles } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    findComposeFiles("/etc/docker/compose");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("find");
    expect(args).toContain("/etc/docker/compose");
    expect(args).toContain("-maxdepth");
    expect(args).toContain("2");
    expect(args).toContain("compose.yml");
    expect(args).toContain("docker-compose.yml");
  });
});

describe("listYamlFilesInDir", () => {
  it("spawns find with -maxdepth 1 for *.yml and *.yaml", async () => {
    const { listYamlFilesInDir } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    listYamlFilesInDir("/etc/docker/compose/myapp");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("find");
    expect(args).toContain("/etc/docker/compose/myapp");
    expect(args).toContain("-maxdepth");
    expect(args).toContain("1");
    expect(args).toContain("*.yml");
    expect(args).toContain("*.yaml");
  });
});

describe("createBackupArchive", () => {
  const TMP = "/backups/.backup.abc";
  const DEST = "/backups/app.bak.tar.gz";
  const all = { includeSnapshots: true, includeSubdirs: true };
  const tarArgs = () => argvs().find(a => a[0] === "tar") ?? [];
  let failing: (argv: string[]) => string | null;
  let subdirs: string;

  beforeEach(() => {
    failing = () => null;
    subdirs = "";
    mockSpawn.mockImplementation((argv: string[]) => {
      const err = failing(argv);
      if (err) return mockProcess("", err);
      if (argv[0] === "mktemp") return mockProcess(`${TMP}\n`);
      if (argv[0] === "find") return mockProcess(subdirs);
      return mockProcess("");
    });
  });

  it("writes into a private folder beside the destination, and moves the finished archive in", async () => {
    const { createBackupArchive } = await import("./files");
    await createBackupArchive("/srv", "app", DEST, all);
    const steps = argvs();
    expect(steps[0]).toEqual(["mktemp", "-d", "-p", "/backups", ".backup.XXXXXXXXXX"]);
    expect(steps[1].slice(0, 5)).toEqual(["tar", "-czf", `${TMP}/archive`, "-C", "/srv"]);
    expect(steps[1][steps[1].length - 1]).toBe("app");
    const order = ["chmod", "mv", "rm"].map(c => steps.findIndex(a => a[0] === c));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(steps).toContainEqual(["chmod", "600", "--", `${TMP}/archive`]);
    expect(steps).toContainEqual(["mv", "--", `${TMP}/archive`, DEST]);
    expect(steps[steps.length - 1]).toEqual(["rm", "-rf", "--", TMP]);
  });

  it.each([
    ["tar", "tar: No space left on device"],
    ["chmod", "chmod: not permitted"],
    ["mv", "mv: cannot move"],
  ])("a failing %s never leaves an archive at the destination, and cleans up", async (cmd, message) => {
    const { createBackupArchive } = await import("./files");
    failing = argv => (argv[0] === cmd || (cmd === "tar" && argv[0] === "ls") ? message : null);
    await expect(createBackupArchive("/srv", "app", DEST, all)).rejects.toThrow(message);
    if (cmd !== "mv") expect(argvs().some(a => a[0] === "mv")).toBe(false);
    expect(argvs().pop()).toEqual(["rm", "-rf", "--", TMP]);
  });

  it("never writes to the destination when no private folder can be made", async () => {
    const { createBackupArchive } = await import("./files");
    failing = argv => (argv[0] === "mktemp" ? "mktemp: read-only" : null);
    await expect(createBackupArchive("/srv", "app", DEST, all)).rejects.toThrow("read-only");
    expect(argvs()).toHaveLength(1);
  });

  it("passes on tar's warning about files it had to leave out", async () => {
    const { createBackupArchive } = await import("./files");
    failing = argv => (argv[0] === "tar" ? "tar: app/db: Permission denied" : null);
    const result = await createBackupArchive("/srv", "app", DEST, all);
    expect(result.warning).toContain("app/db");
    expect(argvs()).toContainEqual(["mv", "--", `${TMP}/archive`, DEST]);
  });

  it("keeps the archive out of itself when it is written into the stack's folder", async () => {
    const { createBackupArchive } = await import("./files");
    await createBackupArchive("/srv", "app", DEST, all);
    expect(tarArgs()).toContain("--exclude=.backup.abc");
  });

  it("leaves snapshots out only when asked", async () => {
    const { createBackupArchive } = await import("./files");
    await createBackupArchive("/srv", "app", DEST, all);
    expect(tarArgs()).not.toContain("--wildcards");
    mockSpawn.mockClear();
    await createBackupArchive("/srv", "app", DEST, { ...all, includeSnapshots: false });
    expect(tarArgs()).toContain("--wildcards");
    expect(tarArgs()).toContain("--exclude=*.snapshot.*");
  });

  it("leaves subfolders out by exact name only when asked", async () => {
    const { createBackupArchive } = await import("./files");
    subdirs = "/srv/app/data\n/srv/app/logs\n";
    await createBackupArchive("/srv", "app", DEST, all);
    expect(argvs().some(a => a[0] === "find")).toBe(false);
    expect(tarArgs()).not.toContain("--exclude=app/data");
    mockSpawn.mockClear();
    await createBackupArchive("/srv", "app", DEST, { ...all, includeSubdirs: false });
    expect(tarArgs()).toContain("--exclude=app/data");
    expect(tarArgs()).toContain("--exclude=app/logs");
  });

  it("aborts rather than archiving the subfolders when they cannot be listed", async () => {
    const { createBackupArchive } = await import("./files");
    failing = argv => (argv[0] === "find" ? "find: Permission denied" : null);
    await expect(createBackupArchive("/srv", "app", DEST, { ...all, includeSubdirs: false })).rejects.toThrow();
    expect(argvs().some(a => a[0] === "tar")).toBe(false);
  });

  describe("whose rights it uses", () => {
    const chown = ["chown", "--reference=/backups", "--", `${TMP}/archive`];

    it("rootful, root's folder: admin rights throughout, and the archive stays root's", async () => {
      const { createBackupArchive } = await import("./files");
      rights.owner = "try";
      await createBackupArchive("/srv", "app", DEST, { includeSnapshots: false, includeSubdirs: false });
      expect(new Set(superusers())).toEqual(new Set(["try"]));
      expect(argvs().some(a => a[0] === "chown")).toBe(false);
    });

    it("rootful, the user's own folder: admin rights, and the archive is handed to the user", async () => {
      const { createBackupArchive } = await import("./files");
      await createBackupArchive("/srv", "app", DEST, all);
      expect(new Set(superusers())).toEqual(new Set(["try"]));
      expect(argvs()).toContainEqual(chown);
    });

    it("still keeps the backup when it cannot be handed over", async () => {
      const { createBackupArchive } = await import("./files");
      failing = argv => (argv[0] === "chown" ? "chown: not permitted" : null);
      await createBackupArchive("/srv", "app", DEST, all);
      expect(argvs()).toContainEqual(["mv", "--", `${TMP}/archive`, DEST]);
    });

    it("rootless, the user's own folder: no admin rights at all", async () => {
      const { createBackupArchive } = await import("./files");
      rights.rootless = true;
      await createBackupArchive("/srv", "app", DEST, { includeSnapshots: false, includeSubdirs: false });
      expect(new Set(superusers())).toEqual(new Set([undefined]));
      expect(argvs().some(a => a[0] === "chown")).toBe(false);
    });

    it("rootless, root's folder: admin rights", async () => {
      const { createBackupArchive } = await import("./files");
      rights.rootless = true;
      rights.owner = "try";
      await createBackupArchive("/srv", "app", DEST, all);
      expect(new Set(superusers())).toEqual(new Set(["try"]));
    });

    it("asks about the two folders themselves, not their parents", async () => {
      const { createBackupArchive } = await import("./files");
      const { composeFileSuperuser } = await import("./cockpit");
      await createBackupArchive("/srv", "app", DEST, all);
      expect(composeFileSuperuser).toHaveBeenLastCalledWith(["/srv/app/.", "/backups/."]);
    });
  });
});

describe("readAllProfiles", () => {
  it("returns profiles parsed from the compose file", async () => {
    const { readAllProfiles } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess("services:\n  svc:\n    image: alpine\n    profiles: [dev]\n"));
    const profiles = await readAllProfiles("/path/compose.yml");
    expect(profiles).toEqual(["dev"]);
  });

  it("returns empty array when spawn rejects", async () => {
    const { readAllProfiles } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess("", "permission denied"));
    const profiles = await readAllProfiles("/path/compose.yml");
    expect(profiles).toEqual([]);
  });

  it("returns empty array when compose file has no profiles", async () => {
    const { readAllProfiles } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess("services:\n  web:\n    image: nginx\n"));
    const profiles = await readAllProfiles("/path/compose.yml");
    expect(profiles).toEqual([]);
  });
});

describe("readEnvFile", () => {
  it("returns content and exists:true when file content is non-null", async () => {
    const { readEnvFile } = await import("./files");
    mockRead.mockResolvedValue("KEY=value\n");
    const result = await readEnvFile("/path/.env");
    expect(result).toEqual({ content: "KEY=value\n", exists: true });
  });

  it("returns empty content and exists:false when cockpit.file returns null", async () => {
    const { readEnvFile } = await import("./files");
    mockRead.mockResolvedValue(null);
    const result = await readEnvFile("/path/.env");
    expect(result).toEqual({ content: "", exists: false });
  });
});

describe("saveEnvFile", () => {
  it("calls cockpit.file().replace() with the given content", async () => {
    const { saveEnvFile } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess(""));
    mockRead.mockReturnValue(readResult("KEY=old\n", "1:42"));
    await saveEnvFile("/path/.env", "KEY=value\n");
    expect(mockCockpitFile).toHaveBeenCalledWith("/path/.env", undefined);
    expect(mockReplace).toHaveBeenCalledWith("KEY=value\n", "1:42");
  });

  it("creates a missing file as private before any secret is written to it", async () => {
    const { saveEnvFile } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess(""));
    mockRead.mockReturnValue(readResult("", "1:43"));
    await saveEnvFile("/path/.env", "KEY=value\n");
    const create = mockSpawn.mock.calls.findIndex(c => (c[0] as string[]).join(" ").includes("umask 077"));
    expect(mockSpawn.mock.calls[create][0]).toContain("/path/.env");
    expect(mockSpawn.mock.invocationCallOrder[create]).toBeLessThan(mockReplace.mock.invocationCallOrder[0]);
  });
});

describe("findEnvFiles", () => {
  it("spawns find for .env, .env.*, and *.env files", async () => {
    const { findEnvFiles } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    findEnvFiles("/path/myapp");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("find");
    expect(args).toContain("/path/myapp");
    expect(args).toContain(".env");
    expect(args).toContain(".env.*");
    expect(args).toContain("*.env");
  });
});

describe("createDirectory", () => {
  it("spawns mkdir -p -- <path>", async () => {
    const { createDirectory } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    createDirectory("/path/newdir");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["mkdir", "-p", "--", "/path/newdir"]);
  });

  it("passes superuser: try when provided", async () => {
    const { createDirectory } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    createDirectory("/path/newdir", "try");
    const opts = mockSpawn.mock.calls[0][1] as { superuser?: string };
    expect(opts.superuser).toBe("try");
  });
});

describe("makeTempDir", () => {
  it("spawns mktemp -d", async () => {
    const { makeTempDir } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess("/tmp/tmp.abc123\n"));
    makeTempDir();
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["mktemp", "-d"]);
  });
});

describe("fetchComposeFromGit", () => {
  it("spawns git clone with --depth 1 and target tmpdir", async () => {
    const { fetchComposeFromGit } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    fetchComposeFromGit("https://example.com/repo.git", "/tmp/tmp.abc123");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("git");
    expect(args).toContain("clone");
    expect(args).toContain("--depth");
    expect(args).toContain("1");
    expect(args).toContain("--no-local");
    expect(args).toContain("https://example.com/repo.git");
    expect(args).toContain("/tmp/tmp.abc123");
  });

  it("uses err: out to capture stderr progress output", async () => {
    const { fetchComposeFromGit } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    fetchComposeFromGit("https://example.com/repo.git", "/tmp/tmp.abc123");
    const opts = mockSpawn.mock.calls[0][1] as { err: string };
    expect(opts.err).toBe("out");
  });
});

describe("removeDirectory", () => {
  it("spawns rm -rf -- <path>", async () => {
    const { removeDirectory } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    removeDirectory("/tmp/tmp.abc123");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["rm", "-rf", "--", "/tmp/tmp.abc123"]);
  });

  it("passes superuser: try when provided", async () => {
    const { removeDirectory } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    removeDirectory("/tmp/tmp.abc123", "try");
    const opts = mockSpawn.mock.calls[0][1] as { superuser?: string };
    expect(opts.superuser).toBe("try");
  });
});

describe("removeFile", () => {
  it("spawns rm -- <path>", async () => {
    const { removeFile } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    removeFile("/path/file.txt");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["rm", "--", "/path/file.txt"]);
  });

  it("passes superuser: try when provided", async () => {
    const { removeFile } = await import("./files");
    mockSpawn.mockReturnValue(mockProcess(""));
    removeFile("/path/file.txt", "try");
    const opts = mockSpawn.mock.calls[0][1] as { superuser?: string };
    expect(opts.superuser).toBe("try");
  });
});

// #403: a stack in a folder only root can enter. Every read has to get there in both modes, and
// say why when it cannot.
describe("reads of files the user may not see", () => {
  type Files = typeof import("./files");
  const reads: [string, (f: Files) => Promise<unknown>, unknown][] = [
    ["readComposeFile", async f => f.readComposeFile("/d/compose.yml"), "/d/x"],
    ["listSnapshots", async f => f.listSnapshots("/d/compose.yml"), "/d/x"],
    ["restoreSnapshot", f => f.restoreSnapshot("/d/compose.yml.snapshot.1"), "/d/x"],
    ["findEnvFiles", async f => f.findEnvFiles("/d"), "/d/x"],
    ["listYamlFilesInDir", async f => f.listYamlFilesInDir("/d"), "/d/x"],
    ["findComposeFiles", async f => f.findComposeFiles("/d"), "/d/x"],
    ["listArchiveContents", f => f.listArchiveContents("/d/a.bak.tar.gz"), ["/d/x"]],
    ["readFileFromArchive", f => f.readFileFromArchive("/d/a.bak.tar.gz", "a/compose.yml"), "/d/x"],
    ["findBackupArchives", f => f.findBackupArchives("/d"), ["/d/x"]],
    ["pathExists", f => f.pathExists("/d/a"), true],
    ["directoryHasFiles", f => f.directoryHasFiles("/d"), true],
  ];

  describe.each(reads)("%s", (name, read, expected) => {
    it("rootful: reads a root-only file with admin rights at the first attempt", async () => {
      onlyFor("root", "/d/x");
      expect(await read(await import("./files"))).toEqual(expected);
      expect(superusers()).toEqual(["try"]);
    });

    it("rootful: reads a file that root cannot reach as the user", async () => {
      onlyFor("user", "/d/x");
      expect(await read(await import("./files"))).toEqual(expected);
    });

    it("rootless: reads the user's file without asking for admin rights", async () => {
      rights.rootless = true;
      onlyFor("user", "/d/x");
      expect(await read(await import("./files"))).toEqual(expected);
      expect(superusers()).toEqual([undefined]);
    });

    it("rootless: falls back to admin rights for a root-only file", async () => {
      rights.rootless = true;
      onlyFor("root", "/d/x");
      expect(await read(await import("./files"))).toEqual(expected);
    });

    // The base's archive search answers a failure with an empty list.
    it.skipIf(name === "findBackupArchives").each([false, true])(
      "admin access off, rootless=%s: rejects with the privileged attempt's error", async rootless => {
        rights.rootless = rootless;
        onlyFor("nobody", "");
        await expect(read(await import("./files"))).rejects.toThrow("denied to admin");
      });
  });
});

describe("readEnvFile rights", () => {
  const denyUser = (path: string, opts?: { superuser?: string }) => ({
    ...mockFileHandle, path,
    read: vi.fn(() => (opts?.superuser ? Promise.resolve("K=V") : Promise.reject(new Error("access denied")))),
  });

  it.each([false, true])("reads a root-only .env, rootless=%s", async rootless => {
    const { readEnvFile } = await import("./files");
    rights.rootless = rootless;
    mockCockpitFile.mockImplementation(denyUser);
    expect(await readEnvFile("/d/.env")).toEqual({ content: "K=V", exists: true });
  });

  it("rejects instead of reporting an unreadable .env as missing", async () => {
    const { readEnvFile } = await import("./files");
    await expect(readEnvFile("/d/.env")).rejects.toThrow();
  });
});

describe("writes follow file ownership, not the engine", () => {
  it.each([
    ["the user's file", undefined, undefined],
    ["root's file", "try", { superuser: "try" }],
  ] as const)("%s", async (_name, owner, opts) => {
    const { saveEnvFile, deleteSnapshot } = await import("./files");
    rights.owner = owner;
    mockSpawn.mockImplementation(() => mockProcess(""));
    mockRead.mockReturnValue(readResult("K=old", "1:42"));
    await saveEnvFile("/d/.env", "K=V");
    expect(mockCockpitFile).toHaveBeenCalledWith("/d/.env", opts);
    await deleteSnapshot("/d/compose.yml.snapshot.1");
    expect(superusers()).toEqual([owner, owner]);
  });

  it("does not retry a failed delete with other rights", async () => {
    const { deleteSnapshot } = await import("./files");
    onlyFor("root", "");
    await expect(deleteSnapshot("/d/compose.yml.snapshot.1")).rejects.toThrow("denied to user");
    expect(mockSpawn).toHaveBeenCalledTimes(1);
  });
});

describe("pathExists and directoryHasFiles", () => {
  it("answer false for a missing path only", async () => {
    const { pathExists, directoryHasFiles } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess("", "ls: cannot access '/d': No such file or directory"));
    expect(await pathExists("/d")).toBe(false);
    expect(await directoryHasFiles("/d")).toBe(false);
  });

  // Create Stack and Restore overwrite what these call free.
  it("throw when it cannot be told, so nothing gets overwritten", async () => {
    const { pathExists, directoryHasFiles } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess("", "ls: cannot open directory '/d': Permission denied"));
    await expect(pathExists("/d")).rejects.toThrow("Permission denied");
    await expect(directoryHasFiles("/d")).rejects.toThrow("Permission denied");
  });

  it("an empty directory exists but holds nothing", async () => {
    const { directoryHasFiles } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess(""));
    expect(await directoryHasFiles("/d")).toBe(false);
  });

  it("ask for untranslated messages, which is how a missing path is told apart", async () => {
    const { pathExists } = await import("./files");
    mockSpawn.mockImplementation(() => mockProcess("/d"));
    await pathExists("/d");
    expect((mockSpawn.mock.calls[0][1] as { environ?: string[] }).environ).toEqual(["LC_ALL=C"]);
  });
});

describe("findComposeFiles with a folder it cannot enter", () => {
  const partial = () => {
    const proc = mockProcess("", "find: '/d/x': Permission denied");
    return Object.assign(proc, {
      stream(cb: (d: string) => void) { cb("/d/a/compose.yml\n"); return proc; },
    });
  };

  it.each([[false, 2], [true, 1]])("passes on what was found, then rejects (rootless=%s)", async (rootless, attempts) => {
    const { findComposeFiles } = await import("./files");
    rights.rootless = rootless;
    mockSpawn.mockImplementation(partial);
    let out = "";
    const proc = findComposeFiles("/d");
    proc.stream((d: string) => { out += d; });
    await expect(proc).rejects.toThrow("Permission denied");
    expect(out).toBe("/d/a/compose.yml\n");
    expect(mockSpawn).toHaveBeenCalledTimes(attempts);
  });
});
