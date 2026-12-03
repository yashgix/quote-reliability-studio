import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

// Vite opens a file in your editor on a plain GET, which any website you visit could send
export const noEditorLaunch: Plugin = {
  name: "no-open-in-editor",
  configureServer(server) {
    server.middlewares.use("/__open-in-editor", (_request, response) => {
      response.statusCode = 404;
      response.end();
    });
  },
};

export default defineConfig(({ mode }) => {
  const { API_PORT = "8000" } = loadEnv(mode, ".", "API_");
  return {
    plugins: [react(), noEditorLaunch],
    server: {
      proxy: { "/api": `http://127.0.0.1:${API_PORT}` },
    },
    test: {
      environment: "jsdom",
      setupFiles: ["./tests/setup.ts"],
      css: { modules: { classNameStrategy: "non-scoped" } },
    },
  };
});
