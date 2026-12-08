// @ts-check
import { defineConfig } from "astro/config";

// The site is fully static. Wrangler serves dist/ from Workers Static Assets at the
// edge; only /api/* runs the Worker in src/worker.ts (vote API + Durable Object).
export default defineConfig({
  site: "https://wearealljacky.com",
  output: "static",
  build: { inlineStylesheets: "always" },
});
