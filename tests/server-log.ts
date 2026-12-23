import { vi } from "vitest";
import pino from "pino";

/**
 * Catches what the real server logger writes, after its serializers and its
 * redaction: one string per line, as it would reach the log collector. Until
 * `stop()`, nothing is written, and the level is "info" (tests/setup.ts sets
 * it to "silent").
 *
 * Pass the logger when the test file mocks `@/lib/logger`
 * (`vi.importActual`); otherwise import it from there.
 */
export function captureServerLog(logger: pino.Logger) {
  const stream = (logger as unknown as Record<symbol, NodeJS.WritableStream>)[
    pino.symbols.streamSym
  ];
  const lines: string[] = [];
  const write = vi
    .spyOn(stream, "write")
    .mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
  const level = logger.level;
  logger.level = "info";
  return {
    lines,
    /** The lines, parsed. */
    parsed: () => lines.map((line) => JSON.parse(line) as LogLine),
    stop() {
      logger.level = level;
      write.mockRestore();
    },
  };
}

export type LogLine = Record<string, unknown>;
