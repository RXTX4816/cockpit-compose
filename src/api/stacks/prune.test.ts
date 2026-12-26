import { describe, it, expect, beforeEach, vi } from "vitest";
import { mockSpawn } from "../../test/setup";
import { mockProcess } from "../../test/helpers";
import { listAllImages, listInUseImageIds, pruneImages, removeImages, pruneContainers, pruneVolumes, pruneNetworks } from "./prune";
import { setRuntime } from "../cockpit";

const mode = vi.hoisted(() => ({ rootless: false }));
vi.mock("../cockpit", async (importOriginal) => ({
  ...await importOriginal<typeof import("../cockpit")>(),
  socketSuperuser: () => (mode.rootless ? undefined : "try"),
}));

beforeEach(() => { mockSpawn.mockReset(); setRuntime("docker"); mode.rootless = false; });

describe("listAllImages", () => {
  it("lists every image host-wide (including dangling) with full ids", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    listAllImages();
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("images");
    expect(args).toContain("-a");
    expect(args).toContain("--no-trunc");
    expect(args.join(" ")).toContain("{{.ID}}");
  });
});

describe("listInUseImageIds", () => {
  it("returns [] without inspecting when there are no containers", async () => {
    mockSpawn.mockReturnValueOnce(mockProcess(""));
    const ids = await listInUseImageIds();
    expect(ids).toEqual([]);
    expect(mockSpawn).toHaveBeenCalledTimes(1);
  });

  it("inspects every container id to get the image ids actually in use", async () => {
    mockSpawn
      .mockImplementationOnce(() => mockProcess("c1\nc2\n"))
      .mockImplementationOnce(() => mockProcess("sha256:aaa\nsha256:bbb\n"));
    const ids = await listInUseImageIds();
    expect(ids).toEqual(["sha256:aaa", "sha256:bbb"]);
    const inspectArgs = mockSpawn.mock.calls[1][0] as string[];
    expect(inspectArgs).toContain("inspect");
    expect(inspectArgs).toContain("c1");
    expect(inspectArgs).toContain("c2");
  });
});

describe("pruneImages", () => {
  it("runs the native image prune with -a (all unused, not just dangling)", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    pruneImages();
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("image");
    expect(args).toContain("prune");
    expect(args).toContain("-a");
    expect(args).toContain("-f");
  });

  it("merges stderr into stdout (err: out)", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    pruneImages();
    const opts = mockSpawn.mock.calls[0][1] as { err: string };
    expect(opts.err).toBe("out");
  });
});

describe("removeImages", () => {
  it("runs rmi with every given image id", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    removeImages(["sha256:aaa", "sha256:bbb"]);
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["docker", "rmi", "sha256:aaa", "sha256:bbb"]);
  });
});

describe("pruneContainers", () => {
  it("prunes containers scoped to the project label", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    pruneContainers("myapp");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["docker", "container", "prune", "-f", "--filter", "label=com.docker.compose.project=myapp"]);
  });

  // #274: podman container prune silently skips containers that belong to a pod, which is
  // every podman-compose stack's containers, so it must not be used on podman at all.
  it("on podman, lists the exited containers and removes them directly", async () => {
    setRuntime("podman");
    mockSpawn
      .mockImplementationOnce(() => mockProcess("abc123\ndef456\n"))
      .mockImplementationOnce(() => mockProcess(""));

    await pruneContainers("myapp");

    const psArgs = mockSpawn.mock.calls[0][0] as string[];
    expect(psArgs).toEqual([
      "podman", "ps", "-a",
      "--filter", "status=exited",
      "--filter", "label=com.docker.compose.project=myapp",
      "--format", "{{.ID}}",
    ]);
    expect(mockSpawn.mock.calls[1][0]).toEqual(["podman", "rm", "abc123", "def456"]);
    expect(mockSpawn).not.toHaveBeenCalledWith(
      expect.arrayContaining(["prune"]),
      expect.anything(),
    );
  });

  it("on podman, does not run rm when nothing matches", async () => {
    setRuntime("podman");
    mockSpawn.mockImplementationOnce(() => mockProcess("\n"));

    await pruneContainers("myapp");

    expect(mockSpawn).toHaveBeenCalledTimes(1);
  });
});

describe("pruneVolumes", () => {
  it("prunes volumes scoped to the project label", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    pruneVolumes("myapp");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["docker", "volume", "prune", "-f", "--filter", "label=com.docker.compose.project=myapp"]);
  });
});

describe("pruneNetworks", () => {
  it("prunes networks scoped to the project label", () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    pruneNetworks("myapp");
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toEqual(["docker", "network", "prune", "-f", "--filter", "label=com.docker.compose.project=myapp"]);
  });
});

// Podman picks its image store by who runs the command, so a removal without admin rights in
// rootful mode deletes from the user's own store instead of the one that was previewed.
describe("removals hit the selected engine", () => {
  const removals: [string, () => PromiseLike<unknown>][] = [
    ["pruneImages", () => pruneImages()],
    ["removeImages", () => removeImages(["sha256:aaa"])],
    ["pruneContainers", () => pruneContainers("myapp")],
    ["pruneVolumes", () => pruneVolumes("myapp")],
    ["pruneNetworks", () => pruneNetworks("myapp")],
  ];

  describe.each(["docker", "podman"] as const)("%s", runtime => {
    it.each(removals)("%s", async (_name, remove) => {
      setRuntime(runtime);
      mockSpawn.mockImplementation(() => mockProcess("abc123\n"));
      for (const rootless of [false, true]) {
        mode.rootless = rootless;
        mockSpawn.mockClear();
        await remove();
        const used = mockSpawn.mock.calls.map(c => (c[1] as { superuser?: string }).superuser);
        expect(used.length).toBeGreaterThan(0);
        expect(new Set(used)).toEqual(new Set([rootless ? undefined : "try"]));
      }
    });
  });
});
