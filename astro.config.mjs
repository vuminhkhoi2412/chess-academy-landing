// @ts-check
import { defineConfig, envField } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import vercel from '@astrojs/vercel';

// https://astro.build/config
export default defineConfig({
  // `site` này dùng cho canonical, og:url và sitemap.xml — sửa một chỗ này là đủ.
  site: 'https://globalchess.edu.vn',

  // Trang tĩnh được build sẵn; các trang đặt `export const prerender = false` chạy trên Vercel Serverless Functions,
  // dữ liệu lưu ở Supabase Postgres và ảnh lưu ở Supabase Storage.
  adapter: vercel({
    imageService: true,
  }),

  // Địa chỉ cũ (tiếng Việt) của hai trang pháp lý: giữ link đã chia sẻ và chỉ mục tìm kiếm không chết.
  redirects: {
    '/chinh-sach-bao-mat': { status: 301, destination: '/privacy-policy' },
    '/dieu-khoan-su-dung': { status: 301, destination: '/terms' },
  },

  // Cho phép kiểm tra Origin khi nhận form POST trên domain chính, preview Vercel và localhost.
  security: {
    allowedDomains: [
      { protocol: 'https', hostname: 'globalchess.edu.vn' },
      { protocol: 'https', hostname: '**.globalchess.edu.vn' },
      { protocol: 'https', hostname: '**.vercel.app' },
      { protocol: 'http', hostname: 'localhost' },
    ],
  },

  // URL /exec của Google Apps Script nhận đăng ký, khai trong `.env` local và trong
  // Environment Variables của Vercel. Không có giá trị mặc định nên thiếu biến là build đỗ
  // ngay, thay vì deploy một form không gửi được đi đâu.
  env: {
    schema: {
      PUBLIC_GOOGLE_SHEETS_ENDPOINT: envField.string({
        context: 'client',
        access: 'public',
      }),
    },
  },

  vite: {
    plugins: [tailwindcss()],
    ssr: {
      // sanitize-html (CJS) gọi require('htmlparser2') (ESM): bundle cả cây phụ thuộc vào SSR để chạy ổn trên mọi Node runtime của Vercel.
      noExternal: [
        'sanitize-html',
        'htmlparser2',
        'domhandler',
        'domutils',
        'domelementtype',
        'dom-serializer',
        'entities',
        'escape-string-regexp',
        'is-plain-object',
        'launder',
        'dayjs',
        'parse-srcset',
        'postcss',
        'nanoid',
        'picocolors',
        'source-map-js',
      ],
    },
  },

  integrations: [react(), sitemap()]
});
