import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/models": "http://127.0.0.1:1224",
      "/api": "http://127.0.0.1:1224",
      "/vrm": "http://127.0.0.1:1224",
      "/vrma": "http://127.0.0.1:1224",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        mobile: resolve(__dirname, "mobile.html"),
        pair: resolve(__dirname, "pair.html"),
      },
    },
  },
});
