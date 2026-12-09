import type { NextConfig } from "next";
import { assertEnv } from "./lib/env";

assertEnv();

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/tree-sitter-wasm/out/python/tree-sitter-python.wasm",
      "./node_modules/tree-sitter-wasm/out/toml/tree-sitter-toml.wasm",
      "./node_modules/web-tree-sitter/web-tree-sitter.wasm",
    ],
  },
};

export default nextConfig;
