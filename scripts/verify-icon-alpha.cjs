'use strict';
/* 打包前校验图标四角是透明圆角，而不是截图残留的不透明白底。 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');

function pngChunks(buffer) {
  if (!buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw Error('不是 PNG');
  }
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    if(length > buffer.length - offset - 12) throw Error('PNG chunk 截断：' + type);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    const expected = buffer.readUInt32BE(offset + 8 + length);
    /* PNG uses CRC-32; use the local implementation below to avoid trusting
       declared chunk lengths or corrupted payloads. */
    if(expected !== crc32(Buffer.concat([Buffer.from(type), data]))) throw Error('PNG chunk CRC 校验失败：' + type);
    chunks.push({ type, data });
    offset += length + 12;
  }
  if(offset !== buffer.length) throw Error('PNG 尾部截断');
  if(chunks[0]?.type !== 'IHDR' || chunks[0].data.length !== 13 ||
     chunks.filter(c => c.type === 'IHDR').length !== 1 ||
     chunks.at(-1)?.type !== 'IEND' || chunks.at(-1).data.length !== 0 ||
     chunks.filter(c => c.type === 'IEND').length !== 1) throw Error('PNG 结构无效');
  return chunks;
}

function crc32(buffer){
  let crc=0xffffffff;
  for(const byte of buffer){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
  return (crc^0xffffffff)>>>0;
}

function decodeRgbaPng(buffer, label) {
  const chunks = pngChunks(buffer);
  const ihdr = chunks.find(c => c.type === 'IHDR')?.data;
  if (!ihdr || ihdr.readUInt8(8) !== 8 || ihdr.readUInt8(9) !== 6 || ihdr.readUInt8(10) !== 0 || ihdr.readUInt8(11) !== 0 || ihdr.readUInt8(12) !== 0) {
    throw Error(`${label}: 需要 8-bit non-interlaced RGBA PNG`);
  }
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  if(!width || !height || width > 4096 || height > 4096) throw Error(`${label}: 图标尺寸无效或过大`);
  const stride = width * 4;
  const expectedLength = height * (stride + 1);
  const raw = zlib.inflateSync(Buffer.concat(chunks.filter(c => c.type === 'IDAT').map(c => c.data)), { maxOutputLength: expectedLength });
  if(raw.length !== expectedLength) throw Error(`${label}: 解压后数据长度不符（期望 ${expectedLength} 字节，实际 ${raw.length}）`);
  const pixels = Buffer.alloc(height * stride);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const source = y * (stride + 1);
    const filter = raw[source];
    const row = raw.subarray(source + 1, source + 1 + stride);
    const target = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? target[x - 4] : 0;
      const up = previous[x];
      const upperLeft = x >= 4 ? previous[x - 4] : 0;
      if (filter === 0) target[x] = row[x];
      else if (filter === 1) target[x] = row[x] + left;
      else if (filter === 2) target[x] = row[x] + up;
      else if (filter === 3) target[x] = row[x] + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upperLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upperLeft);
        target[x] = row[x] + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft);
      } else throw Error(`${label}: 不支持的 PNG filter ${filter}`);
    }
    previous = target;
  }
  return { width, height, pixels, stride };
}

function icoPngs(buffer) {
  if (buffer.length < 6 || buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) throw Error('不是 ICO');
  const count = buffer.readUInt16LE(4);
  if(!count || 6 + count * 16 > buffer.length) throw Error('ICO 目录截断');
  const images = [];
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const size = buffer.readUInt8(entry) || 256;
    const offset = buffer.readUInt32LE(entry + 12);
    const length = buffer.readUInt32LE(entry + 8);
    if(!length || offset < 6 + count * 16 || length > buffer.length - offset) throw Error('ICO 图片边界无效');
    images.push([size, buffer.subarray(offset, offset + length)]);
  }
  return images;
}

function assertRoundedCorners(image, label) {
  const corners = [[0, 0], [image.width - 1, 0], [0, image.height - 1], [image.width - 1, image.height - 1]];
  const details = corners.map(([x, y]) => {
    const alpha = image.pixels[y * image.stride + x * 4 + 3];
    if (alpha > 64) throw Error(`${label}: 四角残留不透明像素（${x},${y} alpha=${alpha}）`);
    return alpha;
  });
  console.log(`✓ ${label} ${image.width}x${image.height} 四角透明（alpha ${details.join('/')}）`);
}

module.exports = { decodeRgbaPng, icoPngs, assertRoundedCorners };

if (require.main === module) {
  const ico = fs.readFileSync(path.join(root, 'build', 'icon.ico'));
  for (const [size, png] of icoPngs(ico)) assertRoundedCorners(decodeRgbaPng(png, `icon.ico ${size}`), 'icon.ico');
  assertRoundedCorners(decodeRgbaPng(fs.readFileSync(path.join(root, 'electron', 'tray.png')), 'tray.png'), 'tray.png');
}
