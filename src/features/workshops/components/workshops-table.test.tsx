import { render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A device set to New York time. Set before the table loads, as the date
// formatters are created when their module loads.
vi.hoisted(() => {
  vi.stubEnv("TZ", "America/New_York");
});

const { WorkshopsTable } = await import("./workshops-table");

// The Server Actions behind the table's buttons; these tests never click.
vi.mock("../actions", () => ({
  createWorkshopAction: vi.fn(),
  updateWorkshopAction: vi.fn(),
  deleteWorkshopAction: vi.fn(),
}));

describe("WorkshopsTable on a device set to New York time", () => {
  beforeAll(() => {
    // jsdom has neither: the table switches to cards on small screens, and
    // Radix measures some of its elements.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList;
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("shows when a workshop was created by the Berlin clock", () => {
    // 04:00 on 1 December in Berlin, still 30 November (23:00) in New York.
    render(
      <WorkshopsTable
        workshops={[
          {
            id: "workshop-1",
            name: "Erste Hilfe",
            description: null,
            createdAt: new Date("2026-12-01T03:00:00.000Z"),
          },
        ]}
      />,
    );

    expect(screen.getAllByText(/01\.12\.2026/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/30\.11\.2026/)).not.toBeInTheDocument();
  });
});
