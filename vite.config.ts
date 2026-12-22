import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import agents from "agents/vite";
import { defineConfig } from "vite";

// Only "npm run dev:ai" connects to Workers AI, so "npm run dev" needs no Cloudflare login.
export default defineConfig(({ mode }) => ({
  plugins: [agents(), react(), cloudflare({ remoteBindings: mode === "ai" })],
}));
