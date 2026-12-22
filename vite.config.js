import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: `${projectRoot}src`,
  publicDir: `${projectRoot}public`,
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
  build: {
    outDir: `${projectRoot}dist`,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(projectRoot, "src/index.html"),
        login: resolve(projectRoot, "src/pages/login.html"),
        register: resolve(projectRoot, "src/pages/register.html"),
        resetPassword: resolve(projectRoot, "src/pages/reset-password.html"),
        dashboard: resolve(projectRoot, "src/pages/dashboard.html"),
      },
    },
  },
});
