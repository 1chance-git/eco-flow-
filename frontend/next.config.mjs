/** @type {import('next').NextConfig} */
const API = process.env.MACRO_RADAR_API ?? "http://127.0.0.1:8000";

const nextConfig = {
  reactStrictMode: true,
  // The browser only ever talks to this origin; Next proxies the read-only API.
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${API}/api/v1/:path*` }];
  },
};

export default nextConfig;
