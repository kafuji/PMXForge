import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import info from "../../package.json" with { type: "json" };

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), { name: "app-name", transformIndexHtml: (html) => html.replace("%APP_NAME%", info.productName) }],
  build: { outDir: "../../dist/app", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { proxy: { "/api": { target: "http://127.0.0.1:47931", changeOrigin: true }, "/ws": { target: "ws://127.0.0.1:47931", ws: true, changeOrigin: true } } },
});
