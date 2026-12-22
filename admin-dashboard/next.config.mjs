/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  // Writes /users/index.html, which every static host can serve.
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
