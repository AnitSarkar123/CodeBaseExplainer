import type { NextConfig } from "next";
import { assertEnv } from "./lib/env";

assertEnv();

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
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
