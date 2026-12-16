import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const isolatedPort = process.env.MILJOR_TEST_API_PORT;
const isolatedApi = process.env.NODE_ENV === 'test' && process.env.DB_NAME === 'miljor_test_db' && isolatedPort;
if (isolatedApi && (!/^[1-9]\d{3,4}$/.test(isolatedPort) || Number(isolatedPort) > 65535)) throw new Error('Invalid isolated API port');
const apiTarget = isolatedApi ? `http://127.0.0.1:${isolatedPort}` : 'http://localhost:5000';

const previewImmutableAssets = () => ({
  name: 'miljor-preview-immutable-assets',
  configurePreviewServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url && /^\/assets\/[^?]+\.(js|css|jpg|jpeg|png|webp|svg|woff2?)(\?.*)?$/i.test(req.url)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      next();
    });
  },
});

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), previewImmutableAssets()],
  server: {
    port: 3000,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    allowedHosts: ['.trycloudflare.com'],
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
})
