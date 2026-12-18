import { defineConfig } from "astro/config";

// The site reads ../docs and ../CHANGELOG*.md at build time.
export default defineConfig({
  trailingSlash: "ignore",
  build: { format: "directory" },
  vite: { server: { fs: { allow: [".."] } } },
});
