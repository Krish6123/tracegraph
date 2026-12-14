import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        target: process.env.TRACEGRAPH_API_TARGET || "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("commonjsHelpers")) {
            return "vendor-helpers";
          }
          if (normalized.includes("node_modules/elkjs") || normalized.includes("node_modules/cytoscape-elk")) {
            return "graph-elk";
          }
          if (
            normalized.includes("node_modules/cytoscape-fcose") ||
            normalized.includes("node_modules/cose-base") ||
            normalized.includes("node_modules/layout-base")
          ) {
            return "graph-fcose";
          }
          if (normalized.includes("node_modules/cytoscape")) {
            return "graph-cytoscape";
          }
          return undefined;
        },
      },
    },
  },
});
