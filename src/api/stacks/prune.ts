import { getHost, type HostProcess } from "@rxtx4816/cockpit-plugin-base-react/host";
import { cli, dockerSpawnEnviron, socketSuperuser } from "../cockpit";
import { engine } from "./engine";

// Everything here runs against the store the socket mode selects. Podman keeps a separate one per
// user, so a removal without the listing's rights would delete from a different store than the
// one previewed.

export function removeImages(ids: string[]): CockpitProcess {
  return cockpit.spawn(
    cli("rmi", ...ids),
    { superuser: socketSuperuser(), err: "message", ...dockerSpawnEnviron() },
  );
}

export function listAllImages(): CockpitProcess {
  return cockpit.spawn(
    cli("images", "-a", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedSince}}"),
    { superuser: socketSuperuser(), err: "message", ...dockerSpawnEnviron() },
  );
}

async function fetchLines(proc: HostProcess): Promise<string[]> {
  const output = await proc;
  return output.split("\n").map(l => l.trim()).filter(l => l.length > 0);
}

// Returns the full image ID actually backing each container on the host (running or
// stopped) — e.g. via `docker inspect`, not `docker ps --format {{.Image}}`, since the
// latter reports the *name* used to create the container, not necessarily the image
// currently on disk under that name (a re-pulled ":latest" moves the name to a new ID
// without updating already-created containers' own image reference).
export async function listInUseImageIds(): Promise<string[]> {
  const containerIds = await fetchLines(getHost().run(
    cli("ps", "-a", "--format", "{{.ID}}"),
    { superuser: socketSuperuser(), ...dockerSpawnEnviron() },
  ));
  if (containerIds.length === 0) return [];
  return fetchLines(getHost().run(
    cli("inspect", ...containerIds, "--format", "{{.Image}}"),
    { superuser: socketSuperuser(), ...dockerSpawnEnviron() },
  ));
}

// Runs the native "remove every image not used by any container" prune, host-wide and
// not scoped to one project. -a (not just dangling) is required to match what
// listAllImages/listInUseImageIds preview: images that still have a valid tag but are
// simply unused (e.g. every image belonging to a stack that's fully down, since no
// container then exists to keep any of that stack's images "in use") are not dangling,
// so a plain `image prune` (no -a) would silently leave them behind after the preview
// said otherwise. Delegates to the CLI's own well-tested prune rather than
// reimplementing per-ID selection/removal.
export function pruneImages(): CockpitProcess {
  return cockpit.spawn(
    cli("image", "prune", "-a", "-f"),
    { superuser: socketSuperuser(), err: "out", ...dockerSpawnEnviron() },
  );
}

export function pruneContainers(project: string): CockpitProcess {
  return engine().pruneContainers(project);
}

export function pruneVolumes(project: string): CockpitProcess {
  return cockpit.spawn(
    cli("volume", "prune", "-f", "--filter", `label=com.docker.compose.project=${project}`),
    { superuser: socketSuperuser(), err: "message", ...dockerSpawnEnviron() },
  );
}

export function pruneNetworks(project: string): CockpitProcess {
  return cockpit.spawn(
    cli("network", "prune", "-f", "--filter", `label=com.docker.compose.project=${project}`),
    { superuser: socketSuperuser(), err: "message", ...dockerSpawnEnviron() },
  );
}
