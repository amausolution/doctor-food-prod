import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// En développement, l'API de la caisse locale tourne sur le port 4780.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:4780", changeOrigin: false, headers: { host: "127.0.0.1:4780" } } } },
  build: { outDir: "dist", sourcemap: false },
});
