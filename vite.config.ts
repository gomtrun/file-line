import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "chrome110",
    minify: false,
    sourcemap: true,
    rollupOptions: {
      output: {
        // 拆分第三方依赖：单个 chunk 超过 1MB 时 esbuild 转译会改走临时文件，
        // 部分 Windows 环境（杀毒实时防护）删除该临时文件报 Access is denied，导致打包失败
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (/[\\/](@milkdown|prosemirror-[^\\/]+|@prosemirror-adapter)[\\/]/.test(id)) return "milkdown";
          if (/[\\/](micromark[^\\/]*|mdast-[^\\/]+|remark-[^\\/]+|unified|unist-[^\\/]+|vfile[^\\/]*)[\\/]/.test(id)) return "markdown";
          if (/[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          return "vendor";
        },
      },
    },
  },
});
