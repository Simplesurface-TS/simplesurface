import type { Config } from "tailwindcss";

const broadsheetPreset: Partial<Config> = {
  theme: {
    extend: {
      colors: {
        paper: {
          white: "#FFF8F0",
          cream: "#F5EDDE",
          sand: "#EDE3D1",
          parchment: "#DED4C2",
        },
        ink: {
          black: "#1A1A1A",
          dark: "#3D3D3D",
          medium: "#6B6B6B",
          light: "#9B9B9B",
        },
        accent: {
          amber: "#D4A843",
          "amber-light": "#E8C96A",
          "amber-dark": "#B08A2E",
        },
        semantic: {
          success: "#5B8C5A",
          warning: "#C4943E",
          error: "#B85C5C",
          info: "#5C7A9B",
        },
        canvas: {
          bg: "#F5EDDE",
          grid: "#E5DBC8",
        },
        block: {
          bg: "#FFFBF5",
          border: "#DED4C2",
          selected: "#D4A843",
        },
        moe: {
          "result-bg": "#F0EBE0",
        },
      },
      fontFamily: {
        display: ["var(--font-display)", "Geist", "Inter", "sans-serif"],
        body: ['"Inter"', '"Helvetica Neue"', "sans-serif"],
        mono: ['"JetBrains Mono"', '"Fira Code"', "monospace"],
      },
      fontSize: {
        xs: ["12px", { lineHeight: "1.5" }],
        sm: ["13px", { lineHeight: "1.5" }],
        base: ["14px", { lineHeight: "1.6" }],
        md: ["16px", { lineHeight: "1.5" }],
        lg: ["20px", { lineHeight: "1.4" }],
        xl: ["24px", { lineHeight: "1.3" }],
        // Sprint 28.C — intermediate display step between xl (24) and 2xl (32).
        xxl: ["28px", { lineHeight: "1.25" }],
        "2xl": ["32px", { lineHeight: "1.2" }],
      },
      spacing: {
        "1": "4px",
        "2": "8px",
        "3": "12px",
        "4": "16px",
        "5": "20px",
        "6": "24px",
        "8": "32px",
        "10": "40px",
        "12": "48px",
      },
      borderRadius: {
        sm: "2px",
        md: "4px",
        lg: "6px",
      },
      boxShadow: {
        "elevation-0": "none",
        "elevation-1": "0 1px 2px rgba(26, 26, 26, 0.06)",
        "elevation-2": "0 2px 8px rgba(26, 26, 26, 0.08)",
      },
      transitionDuration: {
        fast: "120ms",
        base: "200ms",
        slow: "350ms",
      },
      transitionTimingFunction: {
        out: "ease-out",
      },
    },
  },
};

export default broadsheetPreset;
