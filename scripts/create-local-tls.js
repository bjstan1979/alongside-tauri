#!/usr/bin/env node
'use strict';
// One-time local certificate generation. Never replaces an existing directory.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
let out = path.resolve(__dirname, '..', '.alongside-tls');
let hasOut = false;
for(let i = 0; i < args.length;){
  if(args[i] === '--out'){
    if(hasOut || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('--out requires one new output directory');
    hasOut = true;
    out = path.resolve(args[i + 1]);
    args.splice(i, 2);
  }else{
    if(args[i].startsWith('-')) throw new Error('Unknown option: ' + args[i]);
    i++;
  }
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
  /* A failed generation must not leave a misleading half-pair that a later
     startup could mistake for a valid certificate. The directory itself is
     user-selected and is never recursively removed. */
  for(const file of [key, cert]){ try{ fs.rmSync(file, { force:true }); }catch{} }
  console.error((err.code === 'ENOENT' ? 'OpenSSL was not found; install openssl first. ' : 'Certificate generation failed. ') +
    'Partial certificate files were removed from ' + out + '.');
  throw err;
}
