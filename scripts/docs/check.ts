/**
 * npm run docs:check [-- --deploy]
 *
 * Fails (exit 1) when the guide doesn't match the app:
 * - a route in App.tsx / the settings tabs without a topic (and not listed as undocumented)
 * - a topic pointing at a route, source file or related topic that no longer exists
 * - a topic missing text in either language
 * - a missing screenshot (any language × viewport)
 * and, in the default (strict) mode used by `npm run verify`, also when
 * - a page's code changed after its screenshots were taken (run docs:capture)
 * - a page's code changed after its text was last confirmed (review it, then docs:review)
 * With --deploy (the Vercel build) those two are printed as warnings: a code
 * change doesn't block a release, but nothing missing or broken is published.
 */
import { checkDocs } from './lib';

const deploy = process.argv.includes('--deploy');
const r = checkDocs();
const line = (s: string) => console.log(`  - ${s}`);

console.log(`Guide coverage: ${r.coverage.documented} of ${r.coverage.routes} app routes documented, ${r.coverage.excluded} deliberately left out.`);
if (r.errors.length) {
  console.log(`\n✗ ${r.errors.length} problem(s):`);
  r.errors.forEach(line);
}
if (r.staleShots.length) {
  console.log(`\n${deploy ? '!' : '✗'} Screenshots older than their page's code (${r.staleShots.length}) — run: npm run docs:capture`);
  line(r.staleShots.join(', '));
}
if (r.needsReview.length) {
  console.log(`\n${deploy ? '!' : '✗'} Pages changed since their guide text was confirmed (${r.needsReview.length}) — read each topic against the page, update it, then: npm run docs:review -- <id …>`);
  line(r.needsReview.join(', '));
}
if (r.orphans.length) {
  console.log(`\n! Image files no topic uses (${r.orphans.length}) — run: npm run docs:capture -- --prune`);
  line(r.orphans.join(', '));
}
const failed = r.errors.length > 0 || (!deploy && (r.staleShots.length > 0 || r.needsReview.length > 0));
console.log(failed ? '\nGuide check failed.' : '\nGuide check passed.');
process.exit(failed ? 1 : 0);
