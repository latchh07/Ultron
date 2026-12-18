import { defineConfig } from "vite";

const backendTarget = process.env.VITE_DEV_PROXY_TARGET || "http://127.0.0.1:8000";

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      "/health": backendTarget,
      "/trials": backendTarget,
      "/rag-trials": backendTarget,
      "/agents": backendTarget,
      "/api": backendTarget,
    },
  },
});
