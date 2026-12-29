import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useEventStream, EVENTS_MAX } from "./useEventStream";
import { mockSpawn } from "../test/setup";
import { mockProcess } from "../test/helpers";

const event1 = JSON.stringify({ time: 1, type: "container", action: "start", actor: { ID: "abc", Attributes: { service: "web" } } });
const event2 = JSON.stringify({ time: 2, type: "container", action: "stop", actor: { ID: "abc", Attributes: { service: "web" } } });

beforeEach(() => { mockSpawn.mockReset(); });

describe("useEventStream", () => {
  it("starts with streaming=false and no events", () => {
    const { result } = renderHook(() => useEventStream("myapp"));
    expect(result.current.streaming).toBe(false);
    expect(result.current.events).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it("start() sets streaming=true and spawns process", async () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    expect(result.current.streaming).toBe(true);
    expect(mockSpawn).toHaveBeenCalledOnce();
    await act(async () => {});
  });

  it("parses JSON event lines", async () => {
    mockSpawn.mockReturnValue(mockProcess(`${event1}\n${event2}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(2));
    expect(result.current.events[0].action).toBe("start");
    expect(result.current.events[1].action).toBe("stop");
  });

  it("reads service and attributes from Docker Compose events", async () => {
    const line = JSON.stringify({
      action: "kill", attributes: { image: "busybox", name: "myapp-web-1", signal: "15" },
      id: "38c1", service: "web", time: "2026-12-29T20:09:46.008Z", type: "container",
    });
    mockSpawn.mockReturnValue(mockProcess(`${line}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    expect(result.current.events[0].actor).toEqual({
      ID: "38c1",
      Attributes: { image: "busybox", name: "myapp-web-1", signal: "15", "com.docker.compose.service": "web" },
    });
  });

  it("reads service and attributes from Podman events", async () => {
    const line = JSON.stringify({
      ID: "736c", Image: "busybox", Name: "myapp-web-1", Status: "create", time: 1798568201, Type: "container",
      Attributes: { "com.docker.compose.project": "myapp", "com.docker.compose.service": "web" },
    });
    mockSpawn.mockReturnValue(mockProcess(`${line}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    expect(result.current.events[0].action).toBe("create");
    expect(result.current.events[0].actor).toEqual({
      ID: "736c",
      Attributes: { name: "myapp-web-1", "com.docker.compose.project": "myapp", "com.docker.compose.service": "web" },
    });
  });

  it("skips malformed JSON lines", async () => {
    mockSpawn.mockReturnValue(mockProcess(`not-json\n${event1}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
  });

  it("sets streaming=false when process resolves", async () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.streaming).toBe(false));
  });

  it("sets error and streaming=false when process rejects", async () => {
    mockSpawn.mockReturnValue(mockProcess("", "stream failed"));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.error).toBe("stream failed"));
    expect(result.current.streaming).toBe(false);
  });

  it("stop() closes process and sets streaming=false", async () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    act(() => { result.current.stop(); });
    expect(result.current.streaming).toBe(false);
    await act(async () => {});
  });

  it("clear() empties events", async () => {
    mockSpawn.mockReturnValue(mockProcess(`${event1}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    act(() => { result.current.clear(); });
    expect(result.current.events).toEqual([]);
  });

  it("caps events at EVENTS_MAX", async () => {
    const lines = Array.from({ length: EVENTS_MAX + 10 }, (_, i) =>
      JSON.stringify({ time: i, type: "container", action: "start", actor: { ID: "x", Attributes: {} } }),
    ).join("\n") + "\n";
    mockSpawn.mockReturnValue(mockProcess(lines));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events.length).toBe(EVENTS_MAX));
  });

  it("spawns docker compose events --json without --since/--until flags", async () => {
    mockSpawn.mockReturnValue(mockProcess(""));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    const args = mockSpawn.mock.calls[0][0] as string[];
    expect(args).toContain("events");
    expect(args).toContain("--json");
    expect(args).not.toContain("--since");
    expect(args).not.toContain("--until");
    await act(async () => {});
  });

  it("start() resets previous events before spawning", async () => {
    mockSpawn.mockReturnValue(mockProcess(`${event1}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    mockSpawn.mockReturnValue(mockProcess(""));
    act(() => { result.current.start(); });
    expect(result.current.events).toHaveLength(0);
    await act(async () => {});
  });

  it("skips empty lines between events", async () => {
    mockSpawn.mockReturnValue(mockProcess(`\n${event1}\n\n${event2}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(2));
  });

  it("produces no events when stream contains only empty lines", async () => {
    mockSpawn.mockReturnValue(mockProcess("\n\n\n"));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    expect(result.current.events).toHaveLength(0);
  });

  it("normalizes Podman-style capitalized event keys", async () => {
    const podmanEvent = JSON.stringify({ Time: "2024-01-01T00:00:00Z", Type: "container", Action: "start", Actor: { ID: "abc", Attributes: { service: "web" } } });
    mockSpawn.mockReturnValue(mockProcess(`${podmanEvent}\n`));
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    expect(result.current.events[0].action).toBe("start");
    expect(result.current.events[0].type).toBe("container");
  });

  it("uses String(ex) when rejection is not an Error instance", async () => {
    mockSpawn.mockReturnValue(
      Object.assign(
        new Promise<string>((_, reject) => queueMicrotask(() => reject("plain string error"))),
        { stream: vi.fn().mockReturnThis(), close: vi.fn(), input: vi.fn() },
      ) as CockpitProcess,
    );
    const { result } = renderHook(() => useEventStream("myapp"));
    act(() => { result.current.start(); });
    await waitFor(() => expect(result.current.error).toBe("plain string error"));
  });
});
