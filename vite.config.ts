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
    strategies: 'injectManifest',
    srcDir: 'src',
    filename: 'sw.ts',
    registerType: 'prompt',
    injectRegister: false,
    manifest: {
      id: './', name: 'Домашние финансы', short_name: 'Финансы', lang: 'ru',
      description: 'Локальное распознавание банковских SMS',
      start_url: './', scope: './', display: 'standalone',
      background_color: '#f5f4ee', theme_color: '#153d36',
      icons: [
        { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: 'icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      // Phase A (default): deploy the local POST handler first. Phase B only
      // after device acceptance of that worker; never advertise to the old SW.
      ...(process.env.PWA_SHARE_TARGET === 'enabled' ? { share_target: {
        action: './receive-share', method: 'POST' as const, enctype: 'multipart/form-data' as const,
        params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'images', accept: ['image/png', 'image/jpeg', 'image/webp'] }] },
      } } : {}),
    },
    injectManifest: {
      globPatterns: ['**/*.{js,css,html,png,svg,json,wasm,gz}'],
      maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
    },
  })],
}));
