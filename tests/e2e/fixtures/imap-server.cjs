// Fake IMAP server for the Yahoo tests: 1,200 messages from three senders.
// Plain (non-TLS) on localhost; the app only connects here in test mode.
const hoodiecrow = require('hoodiecrow-imap');

const port = Number(process.argv[2] || 9143);
const messages = [];
for (let i = 1; i <= 1200; i++) {
  const domain = i % 3 === 0 ? 'promo.shop.com' : i % 3 === 1 ? 'news.letter.com' : 'alerts.chase.com';
  messages.push({
    raw: `From: Sender ${i} <s${i}@${domain}>\r\nTo: tester@yahoo.com\r\nSubject: Message ${i}\r\nDate: Mon, 1 Jan 2024 00:00:00 +0000\r\n\r\nbody ${'x'.repeat(i % 50)}`,
    // A few flagged messages: the app must never delete these.
    flags: i % 100 === 5 ? ['\\Flagged'] : [],
  });
}

hoodiecrow({
  plugins: ['ID', 'UNSELECT', 'ENABLE', 'SPECIAL-USE', 'MOVE', 'UIDPLUS', 'NAMESPACE', 'LITERALPLUS'],
  users: { 'tester@yahoo.com': { password: 'abcdefghijklmnop' } },
  storage: {
    INBOX: { messages },
    // Named differently from "Trash" on purpose: the app must find it by its \Trash flag.
    '': { separator: '/', folders: { 'Deleted Messages': { 'special-use': '\\Trash', messages: [] } } },
  },
}).listen(port, () => console.log(`fake IMAP server on ${port}`));
