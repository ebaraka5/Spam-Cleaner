// Serves dist/ like Netlify does: unknown paths (including /api/*) get index.html with 200.
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../dist');
const port = Number(process.argv[2] || 4174);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

http
  .createServer((req, res) => {
    let file = path.join(root, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, () => console.log(`static site on ${port}`));
