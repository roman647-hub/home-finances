import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ command }) => ({
  base: process.env.PWA_BASE || '/',
  plugins: [react(), {
    name: 'development-csp',
    transformIndexHtml(html) {
      // Vite's React preamble and websocket are development-only.
      return command === 'serve' ? html
        .replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'")
        .replace("connect-src 'self'", "connect-src 'self' ws:") : html;
    },
  }, VitePWA({
    registerType: 'prompt',
    injectRegister: false,
    manifest: {
      id: './', name: 'Домашние финансы', short_name: 'Финансы', lang: 'ru',
      description: 'Локальное распознавание банковских SMS',
      start_url: './', scope: './', display: 'standalone',
      background_color: '#f5f4ee', theme_color: '#153d36',
      icons: [
        { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    },
    workbox: {
      globPatterns: ['**/*.{js,css,html,png,svg,json,wasm,gz}'],
      maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
      navigateFallback: 'index.html',
      cleanupOutdatedCaches: true,
      clientsClaim: true,
    },
  })],
}));
