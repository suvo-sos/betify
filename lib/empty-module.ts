/**
 * Empty stub for Node.js built-ins that a browser dependency references
 * but never calls in the browser.
 *
 * `@anchor-lang/core`'s browser build contains `NodeWallet.local()`,
 * which does `require("fs")` to read a wallet file from disk. That code
 * path is Node-only and is never invoked in the browser, but Turbopack
 * still resolves the `require("fs")` at build time and fails because
 * `fs` has no browser equivalent. Aliasing `fs` to this empty module
 * (next.config.ts `turbopack.resolveAlias`) lets the build pass; the
 * stub is never actually used.
 */
export default {};
