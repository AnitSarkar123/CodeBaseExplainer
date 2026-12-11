import type { NextConfig } from "next";
import { assertEnv } from "./lib/env";

assertEnv();

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/tree-sitter-wasm/out/python/tree-sitter-python.wasm",
      "./node_modules/tree-sitter-wasm/out/toml/tree-sitter-toml.wasm",
      "./node_modules/tree-sitter-wasm/out/go/tree-sitter-go.wasm",
      "./node_modules/tree-sitter-wasm/out/rust/tree-sitter-rust.wasm",
      "./node_modules/tree-sitter-wasm/out/java/tree-sitter-java.wasm",
      "./node_modules/tree-sitter-wasm/out/c/tree-sitter-c.wasm",
      "./node_modules/tree-sitter-wasm/out/cpp/tree-sitter-cpp.wasm",
      "./node_modules/web-tree-sitter/web-tree-sitter.wasm",
    ],
  },
};

export default nextConfig;
