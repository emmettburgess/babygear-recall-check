const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { search } = require('./lib/search');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/search') {
    try {
      send(res, 200, await search(Object.fromEntries(url.searchParams)));
    } catch (err) {
      send(res, 500, { error: err.message });
    }
    return;
  }
  const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, data.toString(), TYPES[path.extname(file)] || 'text/plain');
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Recall checker on http://localhost:${PORT}`));
}

module.exports = { server };
