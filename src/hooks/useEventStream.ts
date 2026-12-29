import { useState, useRef, useCallback } from "react";
import { streamEvents, type ComposeEvent } from "../api";

export const EVENTS_MAX = 500;

/**
 * Reads one event line. Docker Compose prints lowercase keys and the service on its own; Podman
 * prints capitalized keys and the service among the attributes. An event that does nest them in an
 * actor is taken as is.
 */
function parseEvent(line: string): ComposeEvent {
  const raw = JSON.parse(line) as Record<string, unknown>;
  const attributes = (raw["attributes"] ?? raw["Attributes"] ?? {}) as Record<string, string>;
  const name = raw["Name"] as string | undefined;
  const service = raw["service"] as string | undefined;
  return {
    time:   (raw["time"]   ?? raw["Time"]   ?? "") as string | number,
    type:   (raw["type"]   ?? raw["Type"]   ?? "") as string,
    action: (raw["action"] ?? raw["Action"] ?? raw["Status"] ?? "") as string,
    actor:  (raw["actor"]  ?? raw["Actor"]  ?? {
      ID: raw["id"] ?? raw["ID"] ?? "",
      Attributes: {
        ...(name && { name }),
        ...attributes,
        ...(service && { "com.docker.compose.service": service }),
      },
    }) as ComposeEvent["actor"],
  };
}

export function useEventStream(project: string) {
  const [events, setEvents] = useState<ComposeEvent[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const procRef = useRef<CockpitProcess | null>(null);
  const bufRef = useRef("");

  const start = useCallback(() => {
    procRef.current?.close();
    bufRef.current = "";
    setEvents([]);
    setError(null);
    setStreaming(true);

    const proc = streamEvents(project);
    procRef.current = proc;

    proc.stream(data => {
      bufRef.current += data;
      const parts = bufRef.current.split("\n");
      bufRef.current = parts.pop() ?? "";
      const parsed: ComposeEvent[] = [];
      for (const line of parts) {
        if (!line.trim()) continue;
        try {
          parsed.push(parseEvent(line));
        } catch {
          // skip malformed lines
        }
      }
      if (parsed.length > 0) {
        setEvents(prev => {
          const next = [...prev, ...parsed];
          return next.length > EVENTS_MAX ? next.slice(next.length - EVENTS_MAX) : next;
        });
      }
    });

    proc
      .then(() => setStreaming(false))
      .catch((ex: unknown) => {
        setError(ex instanceof Error ? ex.message : String(ex));
        setStreaming(false);
      });
  }, [project]);

  const stop = useCallback(() => {
    procRef.current?.close();
    procRef.current = null;
    setStreaming(false);
  }, []);

  const clear = useCallback(() => setEvents([]), []);

  return { events, streaming, error, start, stop, clear };
}
