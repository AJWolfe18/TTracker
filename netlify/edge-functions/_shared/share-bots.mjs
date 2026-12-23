// The apps whose link previews need per-record tags. Their servers fetch a page
// without running its JavaScript, so og-tags.ts fills the tags in for them.
const SHARE_BOTS = [
  'facebookexternalhit',
  'Facebot',
  'Twitterbot',
  'LinkedInBot',
  'Slackbot',
  'Discordbot',
  'redditbot',
  'WhatsApp',
  'Threads',
];

// Netlify matches this before starting the function, so readers never wait for
// it to wake up (1.5 s after a quiet spell, ADO-667). Its header conditions take
// no regex flags: ignore case by spelling out both cases of every letter.
export const SHARE_BOT_PATTERN = SHARE_BOTS
  .map((name) => name.replace(/[a-z]/gi, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`))
  .join('|');
