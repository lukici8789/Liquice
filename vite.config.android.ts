import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const androidFontFallback = {
  name: "android-font-fallback",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!id.split("?")[0].endsWith("/src/styles.css")) return null;
    return code.replace(/^@import url\("https:\/\/fonts\.googleapis\.com\/[^"]+"\);\s*/m, "");
  },
};

export default defineConfig({
  root: fileURLToPath(new URL("./android/web", import.meta.url)),
  base: "./",
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  plugins: [androidFontFallback, tailwindcss(), viteReact()],
  build: {
    outDir: `${projectRoot}/dist`,
    emptyOutDir: true,
  },
});
