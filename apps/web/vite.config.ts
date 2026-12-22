import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Verdulería Ejemplo',
        short_name: 'Verdulería Ejemplo',
        description: 'Sistema de gestión para una verdulería con varios locales (datos de ejemplo)',
        theme_color: '#1D4E89',
        background_color: '#04070D',
        display: 'standalone',
        icons: [
          { src: '/logo/logo.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  // El service worker de la PWA (offline-first para Camionero/Repartidor)
  // solo se registra sobre el build de producción, no en `vite dev`. Para
  // probar el offline real hay que levantar `vite preview`, que necesita
  // este mismo proxy hacia la API.
  preview: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
});
