import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
const apiOrigin = `http://127.0.0.1:${process.env.BOBIK_API_PORT ?? '3001'}`;
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Бобик Снобик',
        short_name: 'Бобик Снобик',
        lang: 'ru',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#F7F6F2',
        background_color: '#F7F6F2',
        icons: [
          ...[192, 512].map((size) => ({
            src: `/icon-${size}.png`,
            sizes: `${size}x${size}`,
            type: 'image/png',
          })),
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        importScripts: ['/push-handlers.js'],
        globPatterns: ['**/*.{js,css,html,png,woff2}'],
        navigateFallbackDenylist: [/^\/api(?:[/?]|$)/, /^\/health(?:[/?]|$)/],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom/client', 'react-router'] },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/health': apiOrigin,
      '/api': apiOrigin,
    },
  },
});
