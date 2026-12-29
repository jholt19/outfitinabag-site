import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep local webhook startup from generating project instructions or checking upgrade reminders.
  agentRules: false,
  experimental: { agentUpgrade: false },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
    ],
  },
};

export default nextConfig;