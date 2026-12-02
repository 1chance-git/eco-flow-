import type { Config } from "tailwindcss";

// Macro Weather Radar palette: deep-space obsidian canvas, translucent glass panels,
// emerald/cyan = inflows & productive investment, amber = heat, crimson = deficits & stress.
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#060A12",
        panel: "#0D1424",
        line: "rgba(148,163,184,0.14)",
        flow: { in: "#10B981", cyan: "#06B6D4", heat: "#F59E0B", stress: "#F43F5E" },
      },
      fontFamily: {
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
export default config;
