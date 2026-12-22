import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  cacheComponents: true,
  partialPrefetching: true,
  // 慢网（2026-12-21）：/assets 下的画和声音默认是 max-age=0, must-revalidate，每次打开每张图都要再问一次服务器（慢网一次往返就要一两秒）。
  // 改成浏览器缓存 1 小时；过期后 1 天内先用缓存、后台再确认（换了同名图片，下一次打开就是新的）
  async headers() {
    return [{ source: "/assets/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" }] }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
