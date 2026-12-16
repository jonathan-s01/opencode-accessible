export type ThemeColors = {
  bg: string;
  surface: string;
  inset: string;
  bar: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  "on-accent": string;
  focus: string;
  danger: string;
  secondary: string;
  "secondary-border": string;
  link: string;
};

export const colorLabels: Record<keyof ThemeColors, string> = {
  bg: "Page background",
  surface: "Panel background",
  inset: "Inset background (tools, tool activity)",
  bar: "Header, footer and code background",
  border: "Borders",
  text: "Text",
  muted: "Secondary text",
  accent: "Accent and selection background",
  "on-accent": "Text on accent",
  focus: "Focus outline",
  danger: "Stop and reject buttons",
  secondary: "Secondary button background",
  "secondary-border": "Secondary button border",
  link: "Links",
};

export const presets: Record<string, { name: string; dark: boolean; colors: ThemeColors }> = {
  dark: {
    name: "Dark",
    dark: true,
    colors: {
      bg: "#111827", surface: "#1f2937", inset: "#192334", bar: "#0b1220", border: "#46556c",
      text: "#f3f4f6", muted: "#c2ccda", accent: "#80d8ff", "on-accent": "#07121e", focus: "#ffd166",
      danger: "#9c3333", secondary: "#37465b", "secondary-border": "#68778b", link: "#9cddff",
    },
  },
  light: {
    name: "Light",
    dark: false,
    colors: {
      bg: "#f3f4f6", surface: "#ffffff", inset: "#eef1f5", bar: "#e5e9f0", border: "#707b8c",
      text: "#111827", muted: "#374151", accent: "#0b5cad", "on-accent": "#ffffff", focus: "#b45309",
      danger: "#b91c1c", secondary: "#e2e8f0", "secondary-border": "#64748b", link: "#0b4f9c",
    },
  },
  "high-contrast-dark": {
    name: "High contrast dark",
    dark: true,
    colors: {
      bg: "#000000", surface: "#000000", inset: "#0a0a0a", bar: "#000000", border: "#ffffff",
      text: "#ffffff", muted: "#ffffff", accent: "#ffff00", "on-accent": "#000000", focus: "#00ffff",
      danger: "#ff3b3b", secondary: "#000000", "secondary-border": "#ffffff", link: "#7fd4ff",
    },
  },
  "high-contrast-light": {
    name: "High contrast light",
    dark: false,
    colors: {
      bg: "#ffffff", surface: "#ffffff", inset: "#ffffff", bar: "#ffffff", border: "#000000",
      text: "#000000", muted: "#000000", accent: "#000080", "on-accent": "#ffffff", focus: "#c2410c",
      danger: "#8b0000", secondary: "#ffffff", "secondary-border": "#000000", link: "#0000cc",
    },
  },
};

export type ThemeSettings = {
  preset: string;
  /** Overrides on top of the preset. */
  colors: Partial<ThemeColors>;
  fontScale: number;
  fontFamily: string;
};

export const defaultTheme: ThemeSettings = { preset: "dark", colors: {}, fontScale: 1, fontFamily: "" };

export function resolveColors(theme: ThemeSettings): ThemeColors {
  return { ...(presets[theme.preset] ?? presets.dark).colors, ...theme.colors };
}

export function applyTheme(theme: ThemeSettings) {
  const root = document.documentElement;
  const colors = resolveColors(theme);
  for (const [key, value] of Object.entries(colors)) root.style.setProperty(`--${key}`, value);
  root.style.setProperty("--font-scale", String(theme.fontScale));
  if (theme.fontFamily.trim()) root.style.setProperty("--font-family", theme.fontFamily);
  else root.style.removeProperty("--font-family");
  root.style.colorScheme = (presets[theme.preset] ?? presets.dark).dark ? "dark" : "light";
}

function luminance(hex: string) {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}
