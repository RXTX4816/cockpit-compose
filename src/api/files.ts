import { drainProcess } from "../lib/drainProcess";
import { getHost } from "@rxtx4816/cockpit-plugin-base-react/host";
import type { Snapshot } from "./types";
import { getProfilesFromCompose } from "./parsing";
import {
  createTarArchive,
  extractTarArchive,
  listTarArchives,
  listArchiveMembers,
  readArchiveMember,
  type TarCreateResult,
} from "@rxtx4816/cockpit-plugin-base-react/lib/tar";
import { readFile } from "@rxtx4816/cockpit-plugin-base-react/lib/cockpit-fs";
import { composeFileSuperuser, isRootlessMode, socketSuperuser } from "./cockpit";
import { makeFakeProcess } from "./stacks/internal";

/**
 * Runs a read-only operation with the rights the socket mode calls for, then once more with the
 * other rights if that fails. The stack's files can be out of the user's reach (a root-only
 * directory) and, less often, out of root's (NFS with root_squash, FUSE mounts).
 *
 * Rootful mode starts with admin rights, rootless mode as the user. The error reported is always
 * the privileged attempt's, since that is the one that says something about the file itself.
 * Only for reads: a write that is retried as root would change who owns the file.
 */
async function readEither<T>(read: (superuser?: "try") => Promise<T>): Promise<T> {
  const preferred = socketSuperuser();
  try {
    return await read(preferred);
  } catch (first) {
    try {
      return await read(preferred ? undefined : "try");
    } catch (second) {
      throw preferred ? first : second;
    }
  }
}

function runEither(args: string[]): CockpitProcess {
  return makeFakeProcess(() => readEither(superuser =>
    drainProcess(cockpit.spawn(args, { superuser, err: "message" }))));
}

// Reads via Cockpit's own file channel (cockpit.file()) rather than spawning `cat` — this is
// read far more often than it changes (every stack-list/container poll used to re-spawn it),
// and cockpit.file() skips the process-spawn cost entirely. Falls back to `cat` on any failure.
// Rejects (rather than resolving null) when the file is missing, since every caller handles
// that via try/catch.
export function readComposeFile(path: string): CockpitProcess {
  return makeFakeProcess(() => readEither(async superuser => {
    try {
      const content = await readFile(path, superuser);
      if (content === null) throw new Error(`cockpit.file: ${path}: No such file or directory`);
      return content;
    } catch {
      return await getHost().run(["cat", path], { superuser });
    }
  }));
}

export async function readAllProfiles(configFile: string): Promise<string[]> {
  try {
    const content = await drainProcess(readComposeFile(configFile));
    return getProfilesFromCompose(content);
  } catch {
    return [];
  }
}

/**
 * Saves a file without changing who may read it. Cockpit swaps in a new file, and copies the old
 * one's owner and mode to it only when given the tag of the version being replaced. Without the
 * tag every save would open a 0640 file, secrets included, to all users.
 */
async function replaceKeepingAccess(path: string, content: string, superuser?: "try"): Promise<void> {
  // The base's types leave out the tag that Cockpit passes along with the content.
  const file = cockpit.file(path, superuser ? { superuser } : undefined) as unknown as {
    read(): { then(ok: (content: string | null, tag?: string) => void, failed: (e: unknown) => void): unknown };
    replace(content: string, tag?: string): Promise<void>;
  };
  const tag = await new Promise<string | undefined>((resolve, reject) => {
    file.read().then((_content, currentTag) => resolve(currentTag), reject);
  });
  await file.replace(content, tag);
}

export async function saveComposeFile(path: string, content: string, superuser?: "try"): Promise<void> {
  await replaceKeepingAccess(path, content, superuser);
}

export async function saveSnapshot(composeFilePath: string, content: string, superuser?: "try"): Promise<Snapshot> {
  const timestamp = Date.now();
  const snapshotPath = `${composeFilePath}.snapshot.${timestamp}`;
  // An empty file with the compose file's mode first, so the content is never more widely readable
  // than the original.
  await getHost().run(["cp", "--attributes-only", "--preserve=mode", "--", composeFilePath, snapshotPath], { superuser });
  await replaceKeepingAccess(snapshotPath, content, superuser);
  return {
    timestamp,
    name: new Date(timestamp).toLocaleString(),
    path: snapshotPath,
  };
}

export function listSnapshots(composeFilePath: string): CockpitProcess {
  const dir = composeFilePath.substring(0, composeFilePath.lastIndexOf("/"));
  const filename = composeFilePath.substring(composeFilePath.lastIndexOf("/") + 1);
  return runEither(["find", dir, "-maxdepth", "1", "-name", `${filename}.snapshot.*`, "-type", "f"]);
}

export async function restoreSnapshot(snapshotPath: string): Promise<string> {
  return readEither(superuser => getHost().run(["cat", snapshotPath], { superuser }));
}

export async function deleteSnapshot(snapshotPath: string): Promise<void> {
  const superuser = await composeFileSuperuser([snapshotPath]);
  await cockpit.spawn(["rm", snapshotPath], { superuser, err: "message" });
}

export async function readEnvFile(path: string): Promise<{ content: string; exists: boolean }> {
  const content = await readEither(superuser => readFile(path, superuser));
  return content === null
    ? { content: "", exists: false }
    : { content, exists: true };
}

/** Saves an env file. These usually hold secrets, so a new one is readable by its owner only. */
export async function saveEnvFile(path: string, content: string): Promise<void> {
  const superuser = await composeFileSuperuser([path]);
  // Appending nothing creates a missing file and leaves an existing one as it is.
  await getHost().run(["sh", "-c", 'umask 077 && : >> "$1"', "sh", path], { superuser });
  await replaceKeepingAccess(path, content, superuser);
}

export function findEnvFiles(dir: string): CockpitProcess {
  return runEither(["find", dir, "-maxdepth", "1", "-type", "f",
    "(", "-name", ".env", "-o", "-name", ".env.*", "-o", "-name", "*.env", ")"]);
}

export function listYamlFilesInDir(dir: string): CockpitProcess {
  return runEither(["find", dir, "-maxdepth", "1", "-type", "f",
    "(", "-name", "*.yml", "-o", "-name", "*.yaml", ")"]);
}

// find fails when any single directory on the way is unreadable, but still lists the rest.
// What it did list is passed on along with the failure, so that a scan can show it.
export function findComposeFiles(dir: string, maxDepth: number = 2): CockpitProcess {
  const args = ["find", dir, "-maxdepth", String(maxDepth), "-type", "f",
    "(", "-name", "compose.yml", "-o", "-name", "compose.yaml",
    "-o", "-name", "docker-compose.yml", "-o", "-name", "docker-compose.yaml", ")"];
  return makeFakeProcess(async emit => {
    let partial = "";
    try {
      const { out, failure } = await readEither(async (superuser): Promise<{ out: string; failure?: unknown }> => {
        let out = "";
        const proc = cockpit.spawn(args, { superuser, err: "message" });
        proc.stream((d: string) => { out += d; });
        try {
          await proc;
        } catch (e) {
          // Rootless mode: what the user can see is what was asked for, so a folder that only
          // root can enter somewhere below is no reason to search it all again as root.
          if (out && isRootlessMode()) return { out, failure: e };
          if (out.length > partial.length) partial = out;
          throw e;
        }
        return { out };
      });
      if (failure === undefined) return out;
      partial = out;
      throw failure;
    } catch (e) {
      if (partial) emit(partial);
      throw e;
    }
  });
}

export function createDirectory(path: string, superuser?: "try"): CockpitProcess {
  return cockpit.spawn(["mkdir", "-p", "--", path], { superuser, err: "message" });
}

export function makeTempDir(superuser?: "try"): CockpitProcess {
  return cockpit.spawn(["mktemp", "-d"], { superuser, err: "message" });
}

// Shallow-clone repo to caller-provided tmpdir. Caller reads compose file then calls removeDirectory.
export function fetchComposeFromGit(url: string, tmpDir: string, superuser?: "try"): CockpitProcess {
  return cockpit.spawn(
    ["git", "clone", "--depth", "1", "--no-local",
     "--config", "core.hooksPath=/dev/null",
     "--filter=blob:none", "--", url, tmpDir],
    { superuser, err: "out" },
  );
}

export function removeDirectory(path: string, superuser?: "try"): CockpitProcess {
  return cockpit.spawn(["rm", "-rf", "--", path], { superuser, err: "message" });
}

// `ls` output for a path, or null when it does not exist. Anything else that keeps us from
// looking (no permission, an I/O error) is thrown: callers use the answer to decide whether
// something would be overwritten, so "could not tell" must never read as "nothing there".
async function listPath(args: string[]): Promise<string | null> {
  return readEither(async superuser => {
    try {
      return await drainProcess(cockpit.spawn(["ls", ...args], { superuser, err: "message", environ: ["LC_ALL=C"] }));
    } catch (e) {
      if ((e instanceof Error ? e.message : String(e)).includes("No such file or directory")) return null;
      throw e;
    }
  });
}

/** Whether a path exists. Throws when that cannot be determined. */
export async function pathExists(path: string): Promise<boolean> {
  return await listPath(["-d", "--", path]) !== null;
}

/** Whether a directory exists and holds anything. Throws when that cannot be determined. */
export async function directoryHasFiles(dir: string): Promise<boolean> {
  return !!(await listPath(["-A", "--", dir]))?.trim();
}

export function movePath(from: string, to: string, superuser?: "try"): CockpitProcess {
  return cockpit.spawn(["mv", "--", from, to], { superuser, err: "message" });
}

export function removeFile(path: string, superuser?: "try"): CockpitProcess {
  return cockpit.spawn(["rm", "--", path], { superuser, err: "message" });
}

export async function findBackupArchives(dir: string): Promise<string[]> {
  // listTarArchives answers a failed search with an empty list, so empty is what triggers the
  // second attempt here.
  const preferred = socketSuperuser();
  const found = await listTarArchives(dir, "*.bak.tar.gz", { maxDepth: 1, superuser: preferred });
  if (found.length > 0) return found;
  return listTarArchives(dir, "*.bak.tar.gz", { maxDepth: 1, superuser: preferred ? undefined : "try" });
}

export async function listArchiveContents(archivePath: string): Promise<string[]> {
  return readEither(superuser => listArchiveMembers(archivePath, { superuser }));
}

export async function extractArchive(archivePath: string, targetParentDir: string, superuser?: "try"): Promise<void> {
  return extractTarArchive(archivePath, targetParentDir, { superuser });
}

export async function readFileFromArchive(archivePath: string, memberPath: string): Promise<string> {
  return readEither(superuser => readArchiveMember(archivePath, memberPath, { superuser }));
}

/**
 * Archives a stack's folder to `destPath`.
 *
 * A stack's folder often holds data its containers wrote as root, so in rootful mode this runs
 * with admin rights whoever owns the folder; otherwise only when one of the paths needs it.
 *
 * An archive can contain secrets (`.env`) that only root may read, so it is written inside a
 * private temporary folder, made readable by its owner only, and moved into place when it is
 * complete. `destPath` therefore never exists half-written or readable by others.
 */
export async function createBackupArchive(
  parentDir: string,
  dirName: string,
  destPath: string,
  options: { includeSnapshots: boolean; includeSubdirs: boolean },
): Promise<TarCreateResult> {
  const sourceDir = `${parentDir}/${dirName}`;
  const destDir = destPath.slice(0, destPath.lastIndexOf("/")) || "/";
  // "/." makes this about the folders themselves: their owner, not that of what is above them.
  const ownership = await composeFileSuperuser([`${sourceDir}/.`, `${destDir}/.`]);
  const superuser = socketSuperuser() ?? ownership;

  const exclude: string[] = [];
  const extraArgs: string[] = [];
  if (!options.includeSnapshots) {
    extraArgs.push("--wildcards");
    exclude.push("*.snapshot.*");
  }
  if (!options.includeSubdirs) {
    // Discover immediate subdirectories via find and exclude each by exact name.
    // Wildcard patterns with trailing slash (gitea/*/) are unreliable across GNU tar versions
    // because tar checks paths during traversal without trailing slashes.
    const findOut = await getHost().run(
      ["find", sourceDir, "-mindepth", "1", "-maxdepth", "1", "-type", "d"],
      { superuser },
    );
    for (const line of findOut.trim().split("\n").filter(l => l.trim())) {
      const name = line.substring(line.lastIndexOf("/") + 1);
      exclude.push(`${dirName}/${name}`);
    }
  }

  const tmpDir = (await getHost().run(
    ["mktemp", "-d", "-p", destDir, ".backup.XXXXXXXXXX"], { superuser })).trim();
  try {
    // The destination may be inside the stack's own folder, so keep the archive out of itself.
    exclude.push(tmpDir.slice(tmpDir.lastIndexOf("/") + 1));
    const tmpArchive = `${tmpDir}/archive`;
    const result = await createTarArchive(tmpArchive, parentDir, dirName, { exclude, extraArgs, superuser });
    await getHost().run(["chmod", "600", "--", tmpArchive], { superuser });
    if (superuser && !ownership) {
      // The user's own stack in the user's own folder: hand the archive over. If that is not
      // possible the backup is still good, it just stays with whoever wrote it.
      await getHost().run(["chown", `--reference=${destDir}`, "--", tmpArchive], { superuser }).catch(() => {});
    }
    await movePath(tmpArchive, destPath, superuser);
    return result;
  } finally {
    await removeDirectory(tmpDir, superuser).catch(() => {});
  }
}
