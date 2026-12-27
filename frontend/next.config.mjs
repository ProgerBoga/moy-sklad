/** @type {import('next').NextConfig} */
const config = {
  // The Linux image runs server.js. Local Windows builds run with next start.
  images: { unoptimized: true },
  output: process.env.NEXT_PUBLIC_SKLAD_LIVE === "1" ? "export" : process.platform === "win32" ? undefined : "standalone",
  poweredByHeader: false,
  devIndicators: false,
  experimental: { cpus: 2 },
};
export default config;
