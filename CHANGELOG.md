# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Vercel image optimization**: serve Telegram CDN images through the built-in Vercel Image Optimization endpoint (`/_vercel/image`) with AVIF/WebP conversion, configurable sizes and long-lived CDN caching. Falls back to the plain static proxy on every other platform.
  - `astro.config.mjs`: enable `imageService` and register the Telegram CDN remote patterns for Vercel.
  - `src/lib/telegram/media/utils.ts`: new `getImageSrc()` helper that routes whitelisted hosts through the Vercel optimizer.
  - `src/lib/telegram/media/images.ts` / `link-preview.ts`: use the optimizer, add responsive `srcset`/`sizes`, `decoding="async"`, and `fetchpriority="high"` for the first post's first image.
- **View Transitions**: enable Astro's `ClientRouter` for smooth page transitions, with global fade animations that respect `prefers-reduced-motion`.
  - `src/layouts/BaseLayout.astro`, `src/styles/app/base.css`.
- **Modal transition animations**: animate the image preview modal open/close with opacity and scale transitions, including `@starting-style` support and a reduced-motion fallback (`src/styles/content/interactive.css`).
- **Static proxy redirect handling**: manually follow up to 5 redirects while re-validating the whitelist on every hop, and enforce an 8s fetch timeout.
  - `src/lib/static-proxy.ts`.
- **Unit tests**: cover redirect following/loops, SSRF guards, image loading strategies, and Vercel optimizer fallbacks.
  - `src/lib/static-proxy.test.ts`, `src/lib/telegram/media/utils.test.ts`.

### Changed

- **Eager loading budget**: reduce eager media to the first 3 posts (previously 15), and drop the video `preload` threshold from index 15 to index 2 so off-screen media loads `metadata` only — cutting bandwidth and first-render cost.
  - `src/lib/telegram/media/utils.ts`, `src/lib/telegram/media/playback.ts`.
- **Sanitizer**: allow `sizes`, `decoding` and `fetchpriority` attributes on `<img>` tags to support responsive, prioritized images (`src/lib/sanitize.ts`).
- **Animation jank fixes**: overhaul the transition curves and rendering hints to eliminate dropped frames during view transitions and modal animations.
  - `src/styles/app/base.css`: switch the view-transition easing to Material-style `cubic-bezier()` curves and shorten the translate distance from 8px to 6px.
  - `src/styles/content/interactive.css`: drop the modal's expensive `backdrop-filter: blur(20px)` (compensated with a higher `bg-black/90`), add `will-change: opacity` / `will-change: transform` to promote the animated layers to the GPU, and use a smoother decelerate `cubic-bezier(0.32, 0.72, 0, 1)` with a reduced `scale(0.96)` entry.

### Fixed

- **Vercel thumbnail loading failures**: remove the `protocol: 'https'` restriction from the image optimization `remotePatterns` so Telegram CDN thumbnails served over `http` (or protocol-relative URLs) are no longer rejected by the optimizer (`astro.config.mjs`).

### Security

- **SSRF hardening**: the static proxy now validates the whitelist on every redirect hop, blocking upstream redirects to internal addresses, loopback/link-local hosts and lookalike domains (`src/lib/static-proxy.ts`).
