// The checked Admin bootstrap calls listen(port) without a hostname.
const { Server } = require('node:net')
const listen = Server.prototype.listen
Server.prototype.listen = function (port, ...args) {
  if (typeof port !== 'number' || port !== Number(process.env.PORT)) {
    throw new Error('Unexpected Admin listener arguments')
  }
  return listen.call(this, port, '127.0.0.1', ...args)
}
