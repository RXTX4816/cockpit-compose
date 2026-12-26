import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { RestoreModal } from "./RestoreModal";
import type { ComposeStack } from "../api";
import { mockProcess } from "../test/helpers";

const ARCHIVE_MEMBERS = ["myapp/", "myapp/docker-compose.yml", "myapp/.env"];

vi.mock("../api/files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/files")>();
  return {
    ...actual,
    findBackupArchives: vi.fn(),
    listArchiveContents: vi.fn(),
    readFileFromArchive: vi.fn(),
    extractArchive: vi.fn(),
    findComposeFiles: vi.fn(),
    saveComposeFile: vi.fn(),
  };
});

import { findBackupArchives, listArchiveContents, readFileFromArchive, extractArchive, findComposeFiles, saveComposeFile } from "../api/files";

const mockFindBackupArchives = vi.mocked(findBackupArchives);
const mockListArchiveContents = vi.mocked(listArchiveContents);
const mockReadFileFromArchive = vi.mocked(readFileFromArchive);
const mockExtractArchive = vi.mocked(extractArchive);
const mockFindComposeFiles = vi.mocked(findComposeFiles);
const mockSaveComposeFile = vi.mocked(saveComposeFile);

const ARCHIVE_PATH = "/home/user/stacks/myapp-2026-06-12_12-00-00.bak.tar.gz";

const existingStacks: ComposeStack[] = [
  { Name: "otherapp", Status: "running(1)", ConfigFiles: "/home/user/stacks/otherapp/compose.yml" },
];

function setupDefaultMocks() {
  mockFindBackupArchives.mockResolvedValue([ARCHIVE_PATH]);
  mockListArchiveContents.mockResolvedValue(ARCHIVE_MEMBERS);
  mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n    image: nginx\n");
  mockExtractArchive.mockResolvedValue(undefined);
  mockFindComposeFiles.mockImplementation(() => mockProcess("/home/user/stacks/myapp/docker-compose.yml\n"));
  mockSaveComposeFile.mockResolvedValue(undefined);
  vi.stubGlobal("cockpit", {
    spawn: vi.fn().mockImplementation((args: string[]) => {
      // ls -d check: fail (path doesn't exist) by default
      if (args[0] === "ls") return mockProcess("", "ls: cannot access: No such file or directory");
      if (args[0] === "mv") return mockProcess("");
      if (args[0] === "mktemp") return mockProcess("/tmp/restore-test\n");
      if (args[0] === "rm") return mockProcess("");
      if (args[0] === "cat") return mockProcess("services:\n");
      return mockProcess("");
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setupDefaultMocks();
});

describe("RestoreModal — discovery phase", () => {
  it("auto-scans default scan dir on mount", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => expect(mockFindBackupArchives).toHaveBeenCalledWith("/home/user/stacks"));
  });

  it("shows found archive as a radio option", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText(/myapp-2026-06-12_12-00-00\.bak\.tar\.gz/)).toBeInTheDocument()
    );
  });

  it("shows no-backups-found alert when scan returns empty", async () => {
    mockFindBackupArchives.mockResolvedValue([]);
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(screen.getByText(/No backups found/i)).toBeInTheDocument()
    );
  });

  it("calls onClose when Cancel clicked", async () => {
    const onClose = vi.fn();
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={onClose}
        onRestored={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("RestoreModal — validation phase", () => {
  it("validates archive and shows detected name when archive is selected", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getAllByDisplayValue("myapp").length).toBeGreaterThan(0)
    );
  });

  it("shows name conflict warning when archive name matches a running stack", async () => {
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByText(/already running/i)).toBeInTheDocument()
    );
    expect(screen.getByRole("textbox", { name: /Restore as name/i })).toBeInTheDocument();
  });

  it("uses name: field from compose file as detected name when present", async () => {
    mockReadFileFromArchive.mockResolvedValue("name: myapp-custom\nservices:\n  web:\n");
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getAllByDisplayValue("myapp-custom").length).toBeGreaterThan(0)
    );
  });

  it("Restore button is disabled until validation passes", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: /^Restore$/i })).toBeDisabled();
  });

  it("enables Restore button after successful validation with no conflicts", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
  });
});

describe("RestoreModal — target cannot be checked", () => {
  const selectArchive = async () => {
    render(<RestoreModal existingStacks={existingStacks} defaultScanDir="/home/user/stacks" onClose={vi.fn()} onRestored={vi.fn()} />);
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled());
  };

  it("extracts nothing and shows the error", async () => {
    vi.stubGlobal("cockpit", {
      spawn: vi.fn().mockImplementation((args: string[]) =>
        args[0] === "ls" ? mockProcess("", "ls: cannot access: Permission denied") : mockProcess("")),
    });
    await selectArchive();
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() => expect(screen.getByText(/Permission denied/)).toBeInTheDocument());
    expect(mockExtractArchive).not.toHaveBeenCalled();
  });

  it("asks for the overwrite confirmation when the folder only turns up during the restore", async () => {
    let present = false;
    vi.stubGlobal("cockpit", {
      spawn: vi.fn().mockImplementation((args: string[]) => {
        if (args[0] !== "ls") return mockProcess("");
        return present ? mockProcess("/home/user/stacks/myapp") : mockProcess("", "ls: cannot access: No such file or directory");
      }),
    });
    await selectArchive();
    present = true;
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /I understand/i })).toBeInTheDocument());
    expect(mockExtractArchive).not.toHaveBeenCalled();
  });
});

describe("RestoreModal — target exists warning", () => {
  beforeEach(() => {
    vi.stubGlobal("cockpit", {
      spawn: vi.fn().mockImplementation((args: string[]) => {
        if (args[0] === "ls") return mockProcess("/home/user/stacks/myapp");
        if (args[0] === "mv") return mockProcess("");
        if (args[0] === "cat") return mockProcess("services:\n");
        return mockProcess("");
      }),
    });
  });

  it("shows target-exists warning when target dir already exists", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByText(/already exists/i)).toBeInTheDocument()
    );
  });

  it("Restore button stays disabled until confirmation checkbox checked", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => screen.getByText(/already exists/i));
    expect(screen.getByRole("button", { name: /^Restore$/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /I understand/i }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /I understand/i })).toBeChecked()
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
  });

  it("keeps the confirmation ticked when it is clicked the moment it appears", async () => {
    // Regression: a passive effect used to reset the confirmation the first time it saw the
    // computed target path. React runs passive effects in a later task than the commit that
    // shows the checkbox, so a click landing in between was silently undone. A MutationObserver
    // callback runs right after that commit, before the effect: clicking from it reproduces
    // the ordering on every run instead of depending on scheduler timing.
    let clicked = false;
    const observer = new MutationObserver(() => {
      const box = document.getElementById("rm-target-confirm");
      if (box && !clicked) {
        clicked = true;
        fireEvent.click(box);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      render(
        <RestoreModal
          existingStacks={existingStacks}
          defaultScanDir="/home/user/stacks"
          onClose={vi.fn()}
          onRestored={vi.fn()}
        />
      );
      await waitFor(() => screen.getByText(/myapp-2026-06-12/));
      fireEvent.click(screen.getByRole("radio"));
      await waitFor(() => expect(clicked).toBe(true));
    } finally {
      observer.disconnect();
    }
    // Let any pending effects and the follow-up existence check settle.
    await waitFor(() => expect(screen.getByText(/already exists/i)).toBeInTheDocument());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.getByRole("checkbox", { name: /I understand/i })).toBeChecked();
    expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled();
  });

  it("clears the confirmation when the user changes the stack name", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => screen.getByText(/already exists/i));
    fireEvent.click(screen.getByRole("checkbox", { name: /I understand/i }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.change(screen.getByLabelText(/Restore as name/i), { target: { value: "myapp2" } });
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /I understand/i })).not.toBeChecked()
    );
    expect(screen.getByRole("button", { name: /^Restore$/i })).toBeDisabled();
  });
});

describe("RestoreModal — restore execution", () => {
  it("calls extractArchive and onRestored on successful restore", async () => {
    const onRestored = vi.fn();
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={onRestored}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => screen.getByRole("button", { name: /^Restore$/i, hidden: false }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
    expect(onRestored).toHaveBeenCalledWith(expect.objectContaining({ name: "myapp" }));
  });

  it("shows success state after restore completes", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() =>
      expect(screen.getByText(/Stack restored/i)).toBeInTheDocument()
    );
  });

  it("shows error alert when extractArchive fails", async () => {
    mockExtractArchive.mockRejectedValue(new Error("permission denied"));
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() =>
      expect(screen.getByText(/permission denied/i)).toBeInTheDocument()
    );
  });

  it("extracts into a temp dir (not parent) when rename is needed, protecting the live folder", async () => {
    // Archive root "otherapp" conflicts with existing stack — will be renamed to "otherapp-restored".
    // extractArchive must receive the temp dir, never the live stacks parent, so the live folder is safe.
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    mockFindComposeFiles.mockImplementation(() =>
      mockProcess("/tmp/restore-test/otherapp/docker-compose.yml\n")
    );
    const spawnMock = vi.fn().mockImplementation((args: string[]) => {
      if (args[0] === "ls" && (args[args.length - 1] ?? "").endsWith("otherapp"))
        return mockProcess(args[args.length - 1] ?? "");
      if (args[0] === "ls") return mockProcess("", "ls: cannot access: No such file or directory");
      if (args[0] === "mktemp") return mockProcess("/tmp/restore-test\n");
      if (args[0] === "mv") return mockProcess("");
      if (args[0] === "rm") return mockProcess("");
      if (args[0] === "cat") return mockProcess("services:\n");
      return mockProcess("");
    });
    vi.stubGlobal("cockpit", { spawn: spawnMock });
    const onRestored = vi.fn();
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={onRestored}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getByText(/already running/i)).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
    // extractArchive must have been called with the temp dir, NOT the live stacks parent.
    expect(mockExtractArchive).toHaveBeenCalledWith(
      expect.any(String),
      "/tmp/restore-test",
      "try",
    );
    expect(mockExtractArchive).toHaveBeenCalledOnce();
  });
});

describe("RestoreModal — overwriting an existing target under a new name", () => {
  const TARGET = "/home/user/stacks/otherapp-restored";
  const EXTRACTED = "/tmp/restore-test/otherapp";

  // Archive root "otherapp" collides with a running stack, so the dialog renames it to
  // "otherapp-restored" — and that target directory already exists too.
  function renderOverwrite(spawnMock: ReturnType<typeof vi.fn>, onRestored = vi.fn()) {
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    mockFindComposeFiles.mockImplementation(() => mockProcess(`${EXTRACTED}/docker-compose.yml\n`));
    vi.stubGlobal("cockpit", { spawn: spawnMock });
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={onRestored}
      />
    );
    return onRestored;
  }

  // Each step waits on a chain of mocked async work (archive listing, target checks).
  // Testing Library's 1s default was enough locally but not on a loaded 2-core CI runner
  // running the whole suite in parallel, where the Restore-enabled wait timed out once.
  const SLOW = { timeout: 5000 };

  async function confirmAndRestore() {
    await waitFor(() => screen.getByText(/myapp-2026-06-12/), SLOW);
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => screen.getByText(/already exists/i), SLOW);
    fireEvent.click(screen.getByRole("checkbox", { name: /I understand/i }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled(),
    SLOW);
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
  }

  const isDisplaced = (p: string | undefined) => (p ?? "").startsWith(`${TARGET}.restore-displaced-`);

  it("replaces the existing directory once the overwrite is acknowledged, instead of aborting", async () => {
    const spawnMock = vi.fn().mockImplementation((args: string[]) => {
      if (args[0] === "ls") return mockProcess(args[args.length - 1] ?? "");
      if (args[0] === "mktemp") return mockProcess("/tmp/restore-test\n");
      if (args[0] === "cat") return mockProcess("services:\n");
      return mockProcess("");
    });
    const onRestored = renderOverwrite(spawnMock);
    await confirmAndRestore();
    await waitFor(() => expect(onRestored).toHaveBeenCalledOnce(), SLOW);
    expect(screen.queryByText(/aborting to prevent overwrite/i)).not.toBeInTheDocument();

    // Old directory moved aside, restored copy moved into place, and only then the old
    // one removed — so a failed move can never lose it.
    const calls = spawnMock.mock.calls.map(c => c[0] as string[]);
    const displace = calls.findIndex(a => a[0] === "mv" && a[2] === TARGET && isDisplaced(a[3]));
    const moveIn = calls.findIndex(a => a[0] === "mv" && a[2] === EXTRACTED && a[3] === TARGET);
    const removeOld = calls.findIndex(a => a[0] === "rm" && isDisplaced(a[3]));
    expect(displace).toBeGreaterThan(-1);
    expect(moveIn).toBeGreaterThan(displace);
    expect(removeOld).toBeGreaterThan(moveIn);
  });

  it("puts the original directory back if moving the restored copy into place fails", async () => {
    const spawnMock = vi.fn().mockImplementation((args: string[]) => {
      if (args[0] === "ls") return mockProcess(args[args.length - 1] ?? "");
      if (args[0] === "mktemp") return mockProcess("/tmp/restore-test\n");
      if (args[0] === "cat") return mockProcess("services:\n");
      if (args[0] === "mv" && args[2] === EXTRACTED) return mockProcess("", "mv: cannot move");
      return mockProcess("");
    });
    const onRestored = renderOverwrite(spawnMock);
    await confirmAndRestore();
    await waitFor(() => expect(screen.getByText(/cannot move/i)).toBeInTheDocument(), SLOW);
    expect(onRestored).not.toHaveBeenCalled();

    const calls = spawnMock.mock.calls.map(c => c[0] as string[]);
    expect(calls.some(a => a[0] === "mv" && isDisplaced(a[2]) && a[3] === TARGET)).toBe(true);
    expect(calls.some(a => a[0] === "rm" && isDisplaced(a[3]))).toBe(false);
  });
});

describe("RestoreModal — scan error and rescan", () => {
  it("shows scan error alert when findBackupArchives fails", async () => {
    mockFindBackupArchives.mockRejectedValue(new Error("permission denied"));
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByText(/permission denied/i)).toBeInTheDocument());
  });

  it("shows scan error with String(e) when rejection is not an Error", async () => {
    mockFindBackupArchives.mockRejectedValue("disk full");
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByText(/disk full/i)).toBeInTheDocument());
  });

  it("Rescan button triggers another scan with current scan dir", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => expect(mockFindBackupArchives).toHaveBeenCalledWith("/home/user/stacks"));
    mockFindBackupArchives.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /Rescan/i }));
    await waitFor(() => expect(mockFindBackupArchives).toHaveBeenCalledTimes(1));
  });
});

describe("RestoreModal — validation edge cases", () => {
  it("shows validation error when archive has no root directory", async () => {
    mockListArchiveContents.mockResolvedValue(["file.txt", "another.txt"]);
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByText(/Could not determine archive root directory/i)).toBeInTheDocument()
    );
  });

  it("uses rootDir as name when no compose file found in archive", async () => {
    mockListArchiveContents.mockResolvedValue(["myapp/", "myapp/data.json", "myapp/nginx.conf"]);
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getAllByDisplayValue("myapp").length).toBeGreaterThan(0));
    expect(mockReadFileFromArchive).not.toHaveBeenCalled();
  });

  it("falls back to rootDir when compose file read fails during validation", async () => {
    mockReadFileFromArchive.mockRejectedValue(new Error("not found"));
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getAllByDisplayValue("myapp").length).toBeGreaterThan(0));
    expect(mockReadFileFromArchive).toHaveBeenCalled();
  });

  it("shows name slash error when new name contains a slash", async () => {
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getByText(/already running/i)).toBeInTheDocument());
    const newNameInput = screen.getByRole("textbox", { name: /Restore as name/i });
    fireEvent.change(newNameInput, { target: { value: "my/invalid/name" } });
    await waitFor(() =>
      expect(screen.getByText(/must not contain slashes/i)).toBeInTheDocument()
    );
  });

  it("opens manual path section and triggers validation on input", async () => {
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByText(/Enter archive path manually/i));
    const manualInput = await screen.findByPlaceholderText(/\.bak\.tar\.gz/i);
    fireEvent.change(manualInput, { target: { value: "/custom/path/archive.tar.gz" } });
    await waitFor(() =>
      expect(mockListArchiveContents).toHaveBeenCalledWith("/custom/path/archive.tar.gz")
    );
  });
});

describe("RestoreModal — restore with name update in compose file", () => {
  it("updates compose name field when renaming and compose file has a name: entry", async () => {
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    const spawnMock = vi.fn().mockImplementation((args: string[]) => {
      const path = args[args.length - 1] ?? "";
      // Only the extracted source path (ends with "otherapp") should exist
      if (args[0] === "ls" && path.endsWith("otherapp")) return mockProcess(path);
      if (args[0] === "ls") return mockProcess("", "ls: cannot access: No such file or directory");
      if (args[0] === "mktemp") return mockProcess("/tmp/restore-test\n");
      if (args[0] === "mv") return mockProcess("");
      if (args[0] === "rm") return mockProcess("");
      if (args[0] === "cat") return mockProcess("name: otherapp\nservices:\n  web:\n");
      return mockProcess("");
    });
    vi.stubGlobal("cockpit", { spawn: spawnMock });
    mockFindComposeFiles.mockImplementation(() =>
      mockProcess("/tmp/restore-test/otherapp/docker-compose.yml\n")
    );
    const onRestored = vi.fn();
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={onRestored}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getByText(/already running/i)).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() => expect(mockSaveComposeFile).toHaveBeenCalled());
    expect(mockSaveComposeFile).toHaveBeenCalledWith(
      "/tmp/restore-test/otherapp/docker-compose.yml",
      expect.stringContaining("name: otherapp-restored"),
      "try",
    );
  });
});

describe("RestoreModal — success state", () => {
  it("Close button in success state calls onClose", async () => {
    const onClose = vi.fn();
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={onClose}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Restore$/i })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: /^Restore$/i }));
    await waitFor(() => screen.getByText(/Stack restored/i));
    // PatternFly modal has both a header X button and a footer Close button — click the primary footer one
    const closeButtons = screen.getAllByRole("button", { name: /^Close$/i });
    const primaryClose = closeButtons.find(btn => btn.classList.contains("pf-m-primary"));
    fireEvent.click(primaryClose!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe("RestoreModal — target-exists path correctness (regression)", () => {
  it("does NOT show target-exists warning when only the extraction dir exists but the rename dest does not", async () => {
    // Scenario: archive root is "myapp", user renames to "myapp-2" (name conflict forced).
    // Only "myapp/" exists on disk — NOT "myapp-2/". No warning should appear.
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    vi.stubGlobal("cockpit", {
      spawn: vi.fn().mockImplementation((args: string[]) => {
        const path = args[args.length - 1] ?? "";
        // Only the extraction dir "otherapp" exists; the rename dest "otherapp-restored" does not.
        if (args[0] === "ls" && path.endsWith("otherapp")) return mockProcess(path);
        if (args[0] === "ls") return mockProcess("", "ls: cannot access: No such file or directory");
        if (args[0] === "mv") return mockProcess("");
        if (args[0] === "cat") return mockProcess("services:\n");
        return mockProcess("");
      }),
    });
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    // Should see the name conflict warning (otherapp matches existingStacks)
    await waitFor(() => expect(screen.getByText(/already running/i)).toBeInTheDocument());
    // But should NOT see "already exists" because the rename dest ("otherapp-restored") doesn't exist
    expect(screen.queryByText(/already exists/i)).not.toBeInTheDocument();
  });

  it("shows target-exists warning when the RENAMED destination already exists", async () => {
    // Scenario: archive root "otherapp", user would rename to "otherapp-restored".
    // "otherapp-restored/" already exists on disk — must warn.
    mockListArchiveContents.mockResolvedValue(["otherapp/", "otherapp/docker-compose.yml"]);
    mockReadFileFromArchive.mockResolvedValue("services:\n  web:\n");
    vi.stubGlobal("cockpit", {
      spawn: vi.fn().mockImplementation((args: string[]) => {
        const path = args[args.length - 1] ?? "";
        // The rename dest "otherapp-restored" already exists; extraction dir "otherapp" does not.
        if (args[0] === "ls" && path.endsWith("otherapp-restored")) return mockProcess(path);
        if (args[0] === "ls") return mockProcess("", "ls: cannot access: No such file or directory");
        if (args[0] === "mv") return mockProcess("");
        if (args[0] === "cat") return mockProcess("services:\n");
        return mockProcess("");
      }),
    });
    render(
      <RestoreModal
        existingStacks={existingStacks}
        defaultScanDir="/home/user/stacks"
        onClose={vi.fn()}
        onRestored={vi.fn()}
      />
    );
    await waitFor(() => screen.getByText(/myapp-2026-06-12/));
    fireEvent.click(screen.getByRole("radio"));
    await waitFor(() => expect(screen.getByText(/already running/i)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/already exists/i)).toBeInTheDocument());
  });
});
