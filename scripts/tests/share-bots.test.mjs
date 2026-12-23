// ADO-667: og-tags runs for link-preview bots only, never for readers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SHARE_BOT_PATTERN } from '../../netlify/edge-functions/_shared/share-bots.mjs';

const matches = (ua) => new RegExp(SHARE_BOT_PATTERN).test(ua);

const BOTS = [
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Facebot',
  'Twitterbot/1.0',
  'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)',
  'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
  'Mozilla/5.0 (compatible; redditbot/1.0; +http://www.reddit.com/feedback)',
  'WhatsApp/2.23.20.0',
  'Mozilla/5.0 (compatible; Threads/1.0)',
  'TWITTERBOT/1.0',
  // iMessage names both of the big bots inside a normal Safari string
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
];
const READERS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1',
  // The Facebook app's own browser is a reader, not the preview bot
  'Mozilla/5.0 (Linux; Android 15; SM-G965U) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/540.0.0.0;]',
  '',
];
for (const ua of BOTS) assert.ok(matches(ua), `should get share tags: ${ua}`);
for (const ua of READERS) assert.ok(!matches(ua), `should skip the function: ${ua}`);

// The paths live only in the function's own config. A second entry in
// netlify.toml without the header condition would run it for every reader again.
const ogTags = readFileSync(new URL('../../netlify/edge-functions/og-tags.ts', import.meta.url), 'utf8');
const toml = readFileSync(new URL('../../netlify.toml', import.meta.url), 'utf8');
assert.match(ogTags, /header: \{ 'user-agent': SHARE_BOT_PATTERN \}/);
assert.match(ogTags, /path: \["\/detail\/\*", "\/eos\/\*", "\/scotus\/\*", "\/pardons\/\*"\]/);
assert.doesNotMatch(toml, /og-tags/);

process.stdout.write('share-bots: passed\n');
