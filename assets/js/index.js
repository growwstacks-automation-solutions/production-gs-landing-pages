// ============================================
// Index page JS
// (Scroll / smooth-anchor / FAQ / YouTube-facade
//  handlers live in _shared/page-builder.js.)
//
// The consult form (#consultForm) is submitted ONLY by the script inside
// _shared/components/consult-section.html. This file used to attach a second,
// document-level submit handler that posted straight to the Make webhook with
// no captcha check and redirected to /thank-you/. On the homepage that raced
// the component's own handler, which skipped the captcha and could cancel the
// lead's request to the Neon leads function. Removed on 2026-12-01; see
// docs/DEVELOPMENT_LOG.md.
// ============================================
