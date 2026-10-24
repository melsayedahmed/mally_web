/**
 * npm run docs:review -- <topic-id …> | --all
 *
 * Records that a person has read these topics against the current app and
 * their text is right: stores each topic's current source hash in
 * reviewed.json. Run it after updating a flagged topic (never to silence the
 * check without reading).
 */
import { writeFileSync } from 'node:fs';
import { GUIDE_TOPICS } from '../../apps/web/src/features/guide/registry';
import { REVIEWED_PATH, loadReviewed, sourceHash } from './lib';

const args = process.argv.slice(2);
const all = args.includes('--all');
const ids = all ? GUIDE_TOPICS.map((t) => t.id) : args.filter((a) => !a.startsWith('--'));
if (!ids.length) {
  console.error('Name the topics you reviewed (npm run docs:review -- wallets income) or pass --all.');
  process.exit(1);
}
const reviewed = loadReviewed();
for (const id of ids) {
  const topic = GUIDE_TOPICS.find((t) => t.id === id);
  if (!topic) {
    console.error(`Unknown topic: ${id}`);
    process.exit(1);
  }
  reviewed[id] = sourceHash(topic);
}
const sorted = Object.fromEntries(Object.entries(reviewed).filter(([id]) => GUIDE_TOPICS.some((t) => t.id === id)).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(REVIEWED_PATH, JSON.stringify(sorted, null, 2) + '\n');
console.log(`Marked as reviewed: ${ids.join(', ')}`);
