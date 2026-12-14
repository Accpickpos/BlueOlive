"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type ThemePreference } from "@/lib/theme";

const NEXT: Record<ThemePreference, ThemePreference> = { light: "dark", dark: "system", system: "light" };
const LABEL: Record<ThemePreference, string> = { light: "Light", dark: "Dark", system: "Device setting" };
const ICON = { light: Sun, dark: Moon, system: Monitor } as const;

/** Cycles this device's theme: light → dark → device setting. */
export default function ThemeToggle() {
  const { preference, setUserPreference } = useTheme();
  const Icon = ICON[preference];
  const next = NEXT[preference];

  return (
    <button
      type="button"
      onClick={() => setUserPreference(next)}
      title={`Theme: ${LABEL[preference]}. Switch to ${LABEL[next].toLowerCase()}.`}
      aria-label={`Theme: ${LABEL[preference]}. Switch to ${LABEL[next].toLowerCase()}.`}
      className="p-2 rounded-md text-gray-600 hover:bg-gray-100 hover:text-gray-900"
    >
      <Icon className="h-5 w-5" />
    </button>
  );
}
