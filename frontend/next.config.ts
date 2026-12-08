import type { NextConfig } from "next";
import bundleAnalyzer from '@next/bundle-analyzer';

// Bundle analyzer configuration (only runs when ANALYZE=true)
const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
});

const nextConfig: NextConfig = {
  // Enable Turbopack configuration
  // Required when using webpack config with Turbopack (Next.js 16 default)
  turbopack: {},

  // Enable experimental optimizations for better performance
  experimental: {
    // Optimize package imports to reduce bundle size
    optimizePackageImports: [
      'lucide-react',
      '@radix-ui/react-select',
      '@radix-ui/react-tabs',
      '@radix-ui/react-slot',
      'recharts',
    ],
    // Reduce memory usage in development
    optimizeCss: true,
    // Limit the number of parallel builds
    workerThreads: false,
    cpus: 1,
  },
  
  // Enable compression
  compress: true,
  
  // Image optimization
  images: {
    formats: ['image/avif', 'image/webp'],
    // Add domains if you have external images
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  
  // Reduce page cache for memory efficiency in dev
  onDemandEntries: {
    maxInactiveAge: 30 * 1000, // 30 seconds
    pagesBufferLength: 2,
  },
  
  // Disable x-powered-by header
  poweredByHeader: false,
  
  // Laybye pages moved from the misspelt /laybays to /laybyes.
  async redirects() {
    return [
      {
        source: '/dashboard/pos/laybays/:path*',
        destination: '/dashboard/pos/laybyes/:path*',
        permanent: true,
      },
    ];
  },

  // Generate ETags for better caching
  generateEtags: true,
};

// Wrap with bundle analyzer
export default withBundleAnalyzer(nextConfig);
