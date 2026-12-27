import { render, type RenderOptions } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { ConfigProvider } from "@/features/settings";
import { publicSettings } from "@/lib/settings";

/**
 * render() inside the ConfigProvider, so components that call useConfig()
 * get the public test settings (tests/settings.ts, loaded by tests/setup.ts),
 * as the root layout (src/app/layout.tsx) hands them over in the app.
 */
export function renderWithConfig(
  ui: ReactElement,
  options?: Omit<RenderOptions, "wrapper">,
) {
  const settings = publicSettings();
  function Wrapper({ children }: { children: ReactNode }) {
    return <ConfigProvider settings={settings}>{children}</ConfigProvider>;
  }
  return render(ui, { wrapper: Wrapper, ...options });
}
