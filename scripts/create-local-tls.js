#!/usr/bin/env node
'use strict';
// One-time local certificate generation. Never replaces an existing directory.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
let out = path.resolve(__dirname, '..', '.alongside-tls');
if(args[0] === '--out'){
  if(!args[1]) throw new Error('--out requires a new output directory');
  out = path.resolve(args[1]);
  args.splice(0, 2);
}
const names = [...new Set(['localhost', '127.0.0.1', '::1', ...args])];
const altNames = names.map(name => {
  if(net.isIP(name)) return 'IP:' + name;
  if(name.length > 253 || !name.split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)))
    throw new Error('Expected a hostname or IP address, not a URL: ' + JSON.stringify(name));
  return 'DNS:' + name;
});
// mkdir is deliberately exclusive, including when the target is a symlink.
fs.mkdirSync(out, { mode:0o700 });
const key = path.join(out, 'key.pem');
const cert = path.join(out, 'cert.pem');
try{
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes',
    '-days', '365', '-subj', '/CN=Alongside local HTTPS',
    '-addext', 'subjectAltName=' + altNames.join(','),
    '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment',
    '-addext', 'extendedKeyUsage=serverAuth', '-keyout', key, '-out', cert],
  { stdio:['ignore', 'pipe', 'pipe'] });
  fs.chmodSync(key, 0o600);
  fs.chmodSync(cert, 0o644);
  console.log('Created self-signed certificate (365 days): ' + cert);
  console.log('Names: ' + names.join(', '));
  console.log('Private key stays local; trust/distribute only cert.pem, never key.pem.');
}catch(err){
  // Leave any partial files in the private directory for inspection; never
  // recursively delete an arbitrary --out target or retry over existing keys.
  console.error('Certificate generation failed; inspect ' + out + ' before retrying.');
  throw err;
}
