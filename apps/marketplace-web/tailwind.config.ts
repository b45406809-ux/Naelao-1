import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      // D22.W3: gray-400 and gray-500 text failed WCAG AA contrast (4.5:1) on this app's light surfaces.
      textColor: { gray: { 400: "#646b78", 500: "#4b5563" } },
      colors: {
        brand: {
          50: "#eef2ff", 100: "#e0e7ff", 200: "#c7d2fe",
          300: "#a5b4fc", 400: "#818cf8", 500: "#6366f1",
          600: "#4f46e5", 700: "#4338ca", 800: "#3730a3", 900: "#312e81",
        },
      },
    },
  },
  plugins: [],
};

export default config;
