import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

const MARKDOWN_MATH_PACKAGES = [
  "/node_modules/react-markdown/",
  "/node_modules/remark-gfm/",
  "/node_modules/remark-math/",
  "/node_modules/remark-",
  "/node_modules/rehype-katex/",
  "/node_modules/rehype-highlight/",
  "/node_modules/rehype-",
  "/node_modules/katex/",
  "/node_modules/highlight.js/",
  "/node_modules/lowlight/",
  "/node_modules/unified/",
  "/node_modules/micromark",
  "/node_modules/mdast-",
  "/node_modules/hast-",
  "/node_modules/unist-",
  "/node_modules/vfile",
];

function stripKatexLegacyFonts(): Plugin {
  return {
    name: "strip-katex-legacy-fonts",
    enforce: "pre",
    transform(code, id) {
      const cleanId = id.split("?")[0].replace(/\\/g, "/");
      if (!cleanId.includes("katex") || !cleanId.endsWith(".css")) {
        return null;
      }

      const rewritten = code.replace(/@font-face\s*\{[^}]*\}/g, (faceBlock) =>
        faceBlock.replace(/src\s*:\s*([^;}]+)/g, (fullDecl, srcList: string) => {
          const woff2Sources = srcList
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => /\.woff2(?:['")\s?#]|$)/i.test(entry));
          return woff2Sources.length > 0
            ? `src:${woff2Sources.join(",")}`
            : fullDecl;
        })
      );

      return rewritten === code ? null : { code: rewritten, map: null };
    },
  };
}

export default defineConfig(async () => ({
  plugins: [stripKatexLegacyFonts(), react()],
  clearScreen: false,
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (!norm.includes("/node_modules/")) {
            return undefined;
          }
          if (MARKDOWN_MATH_PACKAGES.some((pkg) => norm.includes(pkg))) {
            return "markdown-math";
          }
          if (
            norm.includes("/node_modules/react/") ||
            norm.includes("/node_modules/react-dom/") ||
            norm.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
