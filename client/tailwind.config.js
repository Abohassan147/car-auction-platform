/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.{js,jsx,ts,tsx}"],
  // The site has one look. `dark:` styles apply only under a `dark` class, which
  // nothing sets, so a visitor's system setting never changes half a page.
  darkMode: "class",
  theme: {
    extend: {
      screens: {
        "nav-desktop": "1148px",
      },
      // The design tokens. Pages name what a colour is for (brand, a surface, a
      // state), not which shade it is, so the look can change in one place.
      colors: {
        brand: {
          DEFAULT: "#22d3ee",
          strong: "#06b6d4",
          soft: "#a5f3fc",
          ink: "#082f49",
        },
        surface: {
          page: "#020617",
          card: "#0f172a",
          raised: "#1e293b",
        },
        ink: {
          DEFAULT: "#f8fafc",
          muted: "#cbd5e1",
          faint: "#94a3b8",
        },
        success: { DEFAULT: "#34d399", soft: "#a7f3d0" },
        warning: { DEFAULT: "#fbbf24", soft: "#fde68a" },
        danger: { DEFAULT: "#f87171", soft: "#fecaca" },
      },
      fontFamily: {
        // Heebo carries Latin and Hebrew; Arabic falls through to Noto Sans Arabic.
        sans: ["Heebo", "Noto Sans Arabic", "Rubik", "system-ui", "-apple-system", "Segoe UI", "Arial", "sans-serif"],
      },
      borderRadius: {
        card: "1rem",
      },
      boxShadow: {
        card: "0 10px 30px -12px rgba(0, 0, 0, 0.6)",
        focus: "0 0 0 3px rgba(34, 211, 238, 0.45)",
      },
      minHeight: {
        // The smallest comfortable touch target.
        tap: "2.75rem",
      },
      minWidth: {
        tap: "2.75rem",
      },
      keyframes: {
        "bid-flash": {
          "0%": { backgroundColor: "rgba(34, 211, 238, 0.35)" },
          "100%": { backgroundColor: "rgba(34, 211, 238, 0)" },
        },
        "price-bump": {
          "0%": { transform: "scale(1)" },
          "35%": { transform: "scale(1.08)" },
          "100%": { transform: "scale(1)" },
        },
        "slide-in": {
          "0%": { opacity: "0", transform: "translateY(-6px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "bid-flash": "bid-flash 1.6s ease-out 1",
        "price-bump": "price-bump 0.5s ease-out 1",
        "slide-in": "slide-in 0.25s ease-out 1",
      },
    },
  },
  plugins: [],
  // Enable RTL support
  corePlugins: {
    preflight: true,
  },
};
