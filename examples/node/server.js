const http = require('http');
const port = process.env.PORT || 3000;
http.createServer((req, res) => res.end('ok\n')).listen(port, '0.0.0.0', () => console.log('listening on ' + port));
