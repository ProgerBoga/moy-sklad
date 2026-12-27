/** @type {import('next').NextConfig} */
const config = {
  // The Linux image runs server.js. Local Windows builds run with next start.
  output: process.platform === "win32" ? undefined : "standalone",
  poweredByHeader: false,
  devIndicators: false,
  experimental: { cpus: 2 },
};
export default config;
