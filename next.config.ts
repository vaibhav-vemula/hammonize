import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native / heavyweight parsers are loaded at runtime on the server, not bundled.
  serverExternalPackages: ["unpdf", "mammoth", "read-excel-file"],
};

export default nextConfig;
