import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    "/api/compare": ["./data/rag-index.json.gz", "./data/rag-index.enc"],
    "/api/corpus": ["./data/rag-index.json.gz", "./data/rag-index.enc"],
    "/api/golden": ["./data/golden-datasets.json.gz", "./data/golden-datasets.enc"],
    "/api/golden/compare": ["./data/rag-index.json.gz", "./data/rag-index.enc", "./data/golden-datasets.json.gz", "./data/golden-datasets.enc"],
  },
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
    ] }];
  },
};

export default config;
