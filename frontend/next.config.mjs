/** @type {import('next').NextConfig} */
const API = process.env.MACRO_RADAR_API ?? "http://127.0.0.1:8000";

// Hosts allowed to load dev-server assets (/_next/*, HMR) when the app is opened through a
// preview URL, tunnel, or a phone on the LAN. Next.js blocks unknown cross-origin dev requests
// (warning today, hard block in the next major). Production (`next start`) is unaffected.
// Extend with MACRO_RADAR_DEV_ORIGINS="my-tunnel.example.com,*.preview.example.app".
const devOrigins = [
  "localhost",
  "127.0.0.1",
  "*.local",
  "*.trycloudflare.com",
  "*.ngrok-free.app",
  "*.ngrok.app",
  "*.app.github.dev",
  ...(process.env.MACRO_RADAR_DEV_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
];

const nextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: devOrigins,
  // The browser only ever talks to this origin (works behind any preview host); Next proxies the
  // read-only API server-side, so no cross-origin request reaches FastAPI from the phone.
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${API}/api/v1/:path*` }];
  },
};

export default nextConfig;
