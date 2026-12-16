/**
 * One structured log line from code that has no request logger (a provider client deep in the research engine).
 * Written to stdout as the same JSON shape the API's own logger uses (`msg`, `level`, `time` plus the fields), so Cloud
 * Logging parses it and a log-based metric can count it by `jsonPayload.msg`. Fields are ids, codes and counts, never
 * the analyst's words.
 */
type Level = "info" | "warn" | "error";
const LEVELS: Record<Level, number> = { info: 30, warn: 40, error: 50 };

let sink: (line: string) => void = (line) => {
  process.stdout.write(line + "\n");
};

/** For tests: where the lines go. Returns a function that puts the default back. */
export function setOpsLogSink(write: (line: string) => void): () => void {
  const prior = sink;
  sink = write;
  return () => {
    sink = prior;
  };
}

export function opsLog(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  try {
    sink(JSON.stringify({ level: LEVELS[level], time: Date.now(), ...fields, msg }));
  } catch {
    // A log line never breaks the work it describes.
  }
}
