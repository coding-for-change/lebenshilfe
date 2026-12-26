"use client";
import { createContext, useContext } from "react";
import type { PublicSettings } from "@/lib/settings-definitions";

export const ConfigContext = createContext<PublicSettings | null>(null);

export function ConfigProvider({
  settings,
  children,
}: {
  settings: PublicSettings;
  children: React.ReactNode;
}) {
  return <ConfigContext value={settings}>{children}</ConfigContext>;
}

export function useConfig(): PublicSettings {
  const config = useContext(ConfigContext);
  if (!config) {
    throw new Error("useConfig must be used inside <ConfigProvider>.");
  }
  return config;
}
