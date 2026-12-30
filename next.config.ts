import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@node-rs/argon2"],
  outputFileTracingIncludes: {
    "/**": ["./knowledge/cards/**/*"],
  },
};

export default nextConfig;
