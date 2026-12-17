const http = require('node:http')
const https = require('node:https')
const fs = require('node:fs')
const [keyPath, certPath, publicPort, adminPort] = process.argv.slice(2)
https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, (req, res) => {
  const forwarded = http.request({
    hostname: '127.0.0.1', port: adminPort, method: req.method, path: req.url,
    headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host },
  }, upstream => { res.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(res) })
  forwarded.on('error', () => { res.statusCode = 502; res.end() })
  req.pipe(forwarded)
}).listen(Number(publicPort), '127.0.0.1')
