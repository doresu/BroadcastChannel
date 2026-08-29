# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **View Transitions**: enable Astro's `ClientRouter` for smooth page transitions, with global fade animations that respect `prefers-reduced-motion`.
  - `src/layouts/BaseLayout.astro`, `src/styles/app/base.css`.
- **Modal transition animations**: animate the image preview modal open/close with opacity and scale transitions, including `@starting-style` support and a reduced-motion fallback (`src/styles/content/interactive.css`).
- **Static proxy redirect handling**: manually follow up to 5 redirects while re-validating the whitelist on every hop, and enforce an 8s fetch timeout.
  - `src/lib/static-proxy.ts`.
- **Unit tests**: cover redirect following/loops, SSRF guards and image loading strategies.
  - `src/lib/static-proxy.test.ts`, `src/lib/telegram/media/utils.test.ts`.

### Changed

- **Revert Vercel image optimization**: serve all Telegram CDN images through the static proxy on every platform — remove the `imageService`/`imagesConfig` block, the `getImageSrc()` helper and its tests so list thumbnails load reliably via the proxy.
  - `astro.config.mjs`, `src/lib/telegram/media/images.ts`, `src/lib/telegram/media/link-preview.ts`, `src/lib/telegram/media/utils.ts`.
- **LCP prioritization**: restore `fetchpriority="high"` on the first post's first image and the first link-preview image so the LCP image starts downloading immediately.
  - `src/lib/telegram/media/images.ts`, `src/lib/telegram/media/link-preview.ts`.
- **Eager loading budget**: reduce eager media to the first 3 posts (previously 15), and drop the video `preload` threshold from index 15 to index 2 so off-screen media loads `metadata` only — cutting bandwidth and first-render cost.
  - `src/lib/telegram/media/utils.ts`, `src/lib/telegram/media/playback.ts`.
- **Sanitizer**: allow `sizes`, `decoding` and `fetchpriority` attributes on `<img>` tags to support responsive, prioritized images (`src/lib/sanitize.ts`).
- **Static proxy response caching**: cache successful proxy responses (`200`) with `Cache-Control: public, max-age=2592000, immutable` for 30 days, so Telegram CDN assets are served from the CDN/edge cache instead of being re-fetched on every hit (`src/lib/static-proxy.ts`).
- **System font stack**: replace the `Verdana` fallback with a modern `system-ui` font stack (no external font downloads, faster first paint), and update the Bear CSS contract test accordingly (`src/styles/app/theme.css`, `src/styles/bear-contract.test.ts`).
- **Animation jank fixes**: overhaul the transition curves and rendering hints to eliminate dropped frames during view transitions and modal animations.
  - `src/styles/app/base.css`: switch the view-transition easing to Material-style `cubic-bezier()` curves and shorten the translate distance from 8px to 6px.
  - `src/styles/content/interactive.css`: drop the modal's expensive `backdrop-filter: blur(20px)` (compensated with a higher `bg-black/90`), add `will-change: opacity` / `will-change: transform` to promote the animated layers to the GPU, and use a smoother decelerate `cubic-bezier(0.32, 0.72, 0, 1)` with a reduced `scale(0.96)` entry.

### Security

- **SSRF hardening**: the static proxy now validates the whitelist on every redirect hop, blocking upstream redirects to internal addresses, loopback/link-local hosts and lookalike domains (`src/lib/static-proxy.ts`).
- **Response security headers**: set `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` and `Referrer-Policy: strict-origin-when-cross-origin` on HTML responses to prevent MIME sniffing, clickjacking and referrer leaks (`src/middleware.ts`).
