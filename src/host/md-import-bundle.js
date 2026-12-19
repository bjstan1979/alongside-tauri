// md-import-bundle: host-page module.
// 外部 Markdown / ZIP 导入时的解包、本地/包内/远程图片解析与落盘上传。
// 纯函数层（readImportZip / extractMarkdownFromZip / resolveMarkdownImages / sniffImageMime）
// 零 DOM 依赖，便于 Node 单测直接覆盖。

const IMAGE_EXT_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
};

const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
const REMOTE_URL_RE = /^https?:\/\//i;
const ALREADY_LOCAL_MEDIA_RE = /^\/images\/[^\s"'<>]+$/i;
const MAX_IMPORT_IMAGES = 100;
const MAX_SINGLE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 120 * 1024 * 1024;
const UPLOAD_CONCURRENCY = 4;

const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
let gb18030Decoder = null;
function decodeTextSmart(bytes, forceUtf8 = false) {
  if (forceUtf8) return utf8Fatal.decode(bytes);
  try {
    return utf8Fatal.decode(bytes);
  } catch {
    try {
      if (!gb18030Decoder) gb18030Decoder = new TextDecoder("gb18030");
      return gb18030Decoder.decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

function extOf(name) {
  const clean = String(name || "").split("#")[0].split("?")[0];
  const m = /\.([a-z0-9]+)$/i.exec(clean);
  return m ? m[1].toLowerCase() : "";
}

function baseName(name) {
  const norm = String(name || "").replace(/\\/g, "/");
  return norm.split("/").pop() || norm;
}

function isJunkEntry(name) {
  return String(name || "")
    .split("/")
    .some((p) => p === "__MACOSX" || p.startsWith("._") || p === ".DS_Store" || p === "Thumbs.db");
}

function normalizeZipPath(raw) {
  const s = String(raw || "").replace(/\\/g, "/");
  if (!s || s.startsWith("/") || /[\x00-\x1f]/.test(s) || /^[a-z]+:/i.test(s)) {
    throw new Error("ZIP 包含不安全的文件路径。");
  }
  const parts = s.split("/");
  if (parts.some((p) => p === "..")) {
    throw new Error("ZIP 包含越界的文件路径。");
  }
  return s;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function sniffImageMime(bytes, fallbackName = "") {
  if (!bytes || bytes.length < 4) return null;
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  const ext = extOf(fallbackName);
  return IMAGE_EXT_MIME[ext] || null;
}

export function bytesToDataUrl(bytes, mime) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  const b64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
  return "data:" + mime + ";base64," + b64;
}

export function base64ToUint8Array(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  if (typeof atob === "function") {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean, "base64"));
}

/* 读取通用 ZIP（支持 STORE / DEFLATE，支持 UTF-8 与 Windows 中文 GB18030 文件名）。 */
export async function readImportZip(
  inputBytes,
  {
    maxEntries = MAX_ZIP_ENTRIES,
    maxEntryBytes = MAX_ZIP_ENTRY_BYTES,
    maxTotalBytes = MAX_ZIP_TOTAL_BYTES,
  } = {},
) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.length < 22) throw new Error("不是有效的 ZIP 文件。");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p) => v.getUint16(p, true);
  const u32 = (p) => v.getUint32(p, true);

  let end = -1;
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
    if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === bytes.length) {
      end = p;
      break;
    }
  }
  if (end < 0) throw new Error("不是完整的 ZIP 文件。");

  const count = u16(end + 10);
  const start = u32(end + 16);
  const size = u32(end + 12);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || !count || count > maxEntries || start + size !== end) {
    throw new Error("不支持这种 ZIP 压缩格式或文件数量超出限制。");
  }

  const entries = new Map();
  let p = start;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > end || u32(p) !== 0x02014b50) throw new Error("ZIP 目录损坏。");
    const flags = u16(p + 8);
    const method = u16(p + 10);
    const crc = u32(p + 16);
    const packed = u32(p + 20);
    const unpacked = u32(p + 24);
    const nameLen = u16(p + 28);
    const extra = u16(p + 30);
    const comment = u16(p + 32);
    const offset = u32(p + 42);
    if (p + 46 + nameLen + extra + comment > end) throw new Error("ZIP 目录损坏。");
    if (flags & 1) throw new Error("暂不支持加密 ZIP，请使用未加密压缩包。");
    const rawNameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    const isUtf8 = (flags & 0x800) !== 0;
    const name = normalizeZipPath(decodeTextSmart(rawNameBytes, isUtf8));
    total += unpacked;
    if (total > maxTotalBytes || unpacked > maxEntryBytes || ![0, 8].includes(method) || offset + 30 > start || u32(offset) !== 0x04034b50) {
      throw new Error("ZIP 内容过大或压缩方式不受支持。");
    }
    const dataStart = offset + 30 + u16(offset + 26) + u16(offset + 28);
    if (dataStart + packed > start) throw new Error("ZIP 文件条目损坏。");
    if (!entries.has(name)) {
      entries.set(name, { method, crc, unpacked, data: bytes.subarray(dataStart, dataStart + packed) });
    }
    p += 46 + nameLen + extra + comment;
  }

  const cache = new Map();
  return {
    has: (name) => entries.has(name),
    names: () => [...entries.keys()],
    async bytes(name) {
      if (cache.has(name)) return cache.get(name);
      const e = entries.get(name);
      if (!e) throw new Error("ZIP 缺少文件：" + name);
      let out = e.data;
      if (e.method === 8) {
        const reader = new Blob([e.data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        const chunks = [];
        let sz = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            sz += value.length;
            if (sz > e.unpacked || sz > maxEntryBytes) throw new Error("ZIP 解压大小超过限制。");
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        out = new Uint8Array(sz);
        let pos = 0;
        for (const c of chunks) { out.set(c, pos); pos += c.length; }
      }
      if (out.length !== e.unpacked || crc32(out) !== e.crc) throw new Error("ZIP 文件校验失败，压缩包可能已损坏。");
      cache.set(name, out);
      return out;
    },
    async text(name) {
      return decodeTextSmart(await this.bytes(name), false);
    },
  };
}

function normRelParts(parts) {
  const out = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.length ? out.join("/") : null;
}

export function resolveZipImageEntry(namesSet, loweredMap, byBasenameMap, baseDir, rawRef) {
  if (!rawRef) return null;
  let ref = String(rawRef).trim();
  if (ref.startsWith("<") && ref.endsWith(">")) ref = ref.slice(1, -1).trim();
  ref = ref.split("#")[0].split("?")[0].trim();
  if (!ref) return null;
  if (/^(?:https?:|data:|javascript:|mailto:|cid:)/i.test(ref)) return null;

  let decoded = ref;
  try { decoded = decodeURIComponent(ref); } catch {}
  decoded = decoded.replace(/\\/g, "/");
  if (/[\x00-\x1f]/.test(decoded) || /^[a-z]+:/i.test(decoded)) return null;

  const candidates = [];
  const addCand = (c) => { if (c && !candidates.includes(c)) candidates.push(c); };
  if (decoded.startsWith("/")) {
    addCand(normRelParts(decoded.slice(1).split("/")));
  } else {
    const dir = baseDir ? (baseDir.endsWith("/") ? baseDir : baseDir + "/") : "";
    addCand(normRelParts((dir + decoded).split("/")));
    addCand(normRelParts(decoded.split("/")));
  }
  for (const c of candidates) {
    if (namesSet.has(c)) return c;
    const hit = loweredMap.get(c.toLowerCase());
    if (hit) return hit;
  }

  const bn = baseName(decoded).toLowerCase();
  const hits = byBasenameMap.get(bn);
  if (hits && hits.length) {
    if (baseDir) {
      const prefix = baseDir.endsWith("/") ? baseDir : baseDir + "/";
      const underSame = hits.find((h) => h.startsWith(prefix));
      if (underSame) return underSame;
    }
    return hits[0];
  }
  return null;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export async function extractMarkdownFromZip(bytes) {
  const zip = await readImportZip(bytes);
  const allFiles = zip.names().filter((n) => !n.endsWith("/") && !isJunkEntry(n));

  const namesSet = new Set(allFiles);
  const loweredMap = new Map();
  const byBasenameMap = new Map();

  for (const name of allFiles) {
    const low = name.toLowerCase();
    if (!loweredMap.has(low)) loweredMap.set(low, name);
    if (IMAGE_EXT_MIME[extOf(name)]) {
      const bn = baseName(name).toLowerCase();
      if (!byBasenameMap.has(bn)) byBasenameMap.set(bn, []);
      byBasenameMap.get(bn).push(name);
    }
  }
  for (const arr of byBasenameMap.values()) {
    arr.sort((a, b) => a.split("/").length - b.split("/").length || collator.compare(a, b));
  }

  let mdEntries = allFiles.filter((n) => {
    const ext = extOf(n);
    return ext === "md" || ext === "markdown";
  });
  if (!mdEntries.length) mdEntries = allFiles.filter((n) => extOf(n) === "txt");
  if (!mdEntries.length) throw new Error("ZIP 压缩包里没有找到 Markdown（.md）文件。");

  mdEntries.sort((a, b) => a.split("/").length - b.split("/").length || collator.compare(a, b));

  const docs = [];
  for (const entryPath of mdEntries) {
    const raw = await zip.text(entryPath);
    const text = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const slash = entryPath.lastIndexOf("/");
    const baseDir = slash >= 0 ? entryPath.slice(0, slash) : "";
    docs.push({ path: entryPath, baseDir, text });
  }

  const resolveZipImage = async (baseDir, rawRef) => {
    const entry = resolveZipImageEntry(namesSet, loweredMap, byBasenameMap, baseDir, rawRef);
    if (!entry) return null;
    const data = await zip.bytes(entry);
    if (!data || !data.length || data.length > MAX_SINGLE_IMAGE_BYTES) return null;
    const mime = sniffImageMime(data, entry);
    if (!mime) return null;
    return bytesToDataUrl(data, mime);
  };

  return { docs, zip, resolveZipImage };
}

export function buildSiblingImageResolver(files) {
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return null;
  const byRel = new Map();
  const byBase = new Map();
  for (const f of list) {
    const rel = String(f.webkitRelativePath || f.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const bn = baseName(f.name || rel).toLowerCase();
    if (rel) byRel.set(rel.toLowerCase(), f);
    if (bn && !byBase.has(bn)) byBase.set(bn, f);
  }
  return async (rawRef) => {
    let ref = String(rawRef || "").trim();
    if (ref.startsWith("<") && ref.endsWith(">")) ref = ref.slice(1, -1).trim();
    ref = ref.split("#")[0].split("?")[0].trim();
    if (!ref) return null;
    try { ref = decodeURIComponent(ref); } catch {}
    ref = ref.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    const hit = byRel.get(ref.toLowerCase()) || byBase.get(baseName(ref).toLowerCase());
    if (!hit || hit.size > MAX_SINGLE_IMAGE_BYTES) return null;
    const buf = typeof hit.arrayBuffer === "function" ? await hit.arrayBuffer() : null;
    if (!buf) return null;
    const bytes = new Uint8Array(buf);
    const mime = sniffImageMime(bytes, hit.name || ref);
    if (!mime) return null;
    return bytesToDataUrl(bytes, mime);
  };
}

function parseMarkdownImageAt(line, startIdx) {
  let i = startIdx + 2;
  let bracketDepth = 1;
  while (i < line.length && bracketDepth > 0) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) { i += 2; continue; }
    if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth--;
    i++;
  }
  if (bracketDepth !== 0) return null;
  const alt = line.slice(startIdx + 2, i - 1);

  if (line[i] === "(") {
    let j = i + 1;
    while (j < line.length && /\s/.test(line[j])) j++;
    let dest;
    if (line[j] === "<") {
      const closeAngle = line.indexOf(">", j + 1);
      if (closeAngle < 0) return null;
      dest = line.slice(j + 1, closeAngle);
      j = closeAngle + 1;
    } else {
      let parenDepth = 0;
      const destStart = j;
      while (j < line.length) {
        const ch = line[j];
        if (ch === "\\" && j + 1 < line.length) { j += 2; continue; }
        if (ch === "(") parenDepth++;
        else if (ch === ")") {
          if (parenDepth === 0) break;
          parenDepth--;
        } else if (/\s/.test(ch)) {
          break;
        }
        j++;
      }
      dest = line.slice(destStart, j);
    }
    while (j < line.length && /\s/.test(line[j])) j++;
    if (line[j] === '"' || line[j] === "'") {
      const q = line[j++];
      while (j < line.length) {
        if (line[j] === "\\" && j + 1 < line.length) { j += 2; continue; }
        if (line[j] === q) { j++; break; }
        j++;
      }
      while (j < line.length && /\s/.test(line[j])) j++;
    }
    if (line[j] !== ")" || !dest) return null;
    return { kind: "inline", start: startIdx, end: j + 1, alt, src: dest };
  }

  if (line[i] === "[") {
    const closeRef = line.indexOf("]", i + 1);
    if (closeRef < 0) return null;
    const refLabel = (line.slice(i + 1, closeRef) || alt).trim().toUpperCase();
    return { kind: "ref", start: startIdx, end: closeRef + 1, alt, refLabel };
  }
  return null;
}

function parseObsidianEmbedAt(line, startIdx) {
  const close = line.indexOf("]]", startIdx + 3);
  if (close < 0) return null;
  const inner = line.slice(startIdx + 3, close).trim();
  if (!inner) return null;
  const pipeIdx = inner.indexOf("|");
  const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
  const aliasRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
  const alt = /^\d+(?:x\d+)?$/i.test(aliasRaw) ? "" : aliasRaw;
  if (!IMAGE_EXT_MIME[extOf(target)]) return null;
  return { kind: "obsidian", start: startIdx, end: close + 2, alt, src: target };
}

function parseHtmlImgAt(line, startIdx) {
  const rest = line.slice(startIdx);
  const m = /^<img\b([^>]*?)\/?>/i.exec(rest);
  if (!m) return null;
  const attrs = m[1];
  const srcM = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/i.exec(attrs);
  if (!srcM) return null;
  const src = (srcM[1] || srcM[2] || srcM[3] || "").trim();
  if (!src) return null;
  const altM = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const alt = altM ? (altM[1] ?? altM[2] ?? "") : "";
  return { kind: "html", start: startIdx, end: startIdx + m[0].length, alt, src };
}

function extractRefDefs(lines) {
  const refs = new Map();
  let inFence = false, fenceChar = "", fenceLen = 0;
  for (const line of lines) {
    const fm = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fm) {
      if (!inFence) {
        if (!(fm[1][0] === "`" && fm[2].includes("`"))) {
          inFence = true; fenceChar = fm[1][0]; fenceLen = fm[1].length;
          continue;
        }
      } else {
        if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*$/.test(fm[2])) inFence = false;
        continue;
      }
    }
    if (inFence) continue;
    const rm = line.match(/^ {0,3}\[([^\]]+)\]:\s*(?:<([^>\n]+)>|([^\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/);
    if (rm) {
      const label = rm[1].trim().toUpperCase();
      const dest = (rm[2] || rm[3] || "").trim();
      if (label && dest && !refs.has(label)) refs.set(label, dest);
    }
  }
  return refs;
}

function scanLineImages(line, refDefs) {
  const hits = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === "`") ticks++;
      const marker = "`".repeat(ticks);
      const close = line.indexOf(marker, i + ticks);
      i = close >= 0 ? close + ticks : i + ticks;
      continue;
    }
    if (line[i] === "\\" && i + 1 < line.length) { i += 2; continue; }
    if (line[i] === "!" && line[i + 1] === "[" && line[i + 2] === "[") {
      const ob = parseObsidianEmbedAt(line, i);
      if (ob) { hits.push(ob); i = ob.end; continue; }
    }
    if (line[i] === "!" && line[i + 1] === "[") {
      const mdImg = parseMarkdownImageAt(line, i);
      if (mdImg) {
        if (mdImg.kind === "ref") {
          const dest = refDefs.get(mdImg.refLabel);
          if (dest) hits.push({ ...mdImg, src: dest });
        } else {
          hits.push(mdImg);
        }
        i = mdImg.end;
        continue;
      }
    }
    if (line[i] === "<" && /^<img\b/i.test(line.slice(i, i + 5))) {
      const htmlImg = parseHtmlImgAt(line, i);
      if (htmlImg) { hits.push(htmlImg); i = htmlImg.end; continue; }
    }
    i++;
  }
  return hits;
}

function escapeMdAlt(alt) {
  return String(alt || "").replace(/[\r\n]+/g, " ").replace(/\]/g, "\\]");
}

export async function resolveMarkdownImages(
  markdown,
  {
    resolveLocalImage = null,
    fetchRemoteImage = null,
    uploadDataUrl = null,
    maxImages = MAX_IMPORT_IMAGES,
  } = {},
) {
  const text = String(markdown || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const refDefs = extractRefDefs(lines);

  const lineHits = new Map();
  const uniqueSources = [];
  const seenSource = new Set();

  let inFence = false, fenceChar = "", fenceLen = 0;
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const fm = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fm) {
      if (!inFence) {
        if (!(fm[1][0] === "`" && fm[2].includes("`"))) {
          inFence = true; fenceChar = fm[1][0]; fenceLen = fm[1].length;
          continue;
        }
      } else {
        if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*$/.test(fm[2])) inFence = false;
        continue;
      }
    }
    if (inFence) continue;
    if (!line.includes("![") && !/<img\b/i.test(line)) continue;

    const hits = scanLineImages(line, refDefs);
    if (!hits.length) continue;
    lineHits.set(lineIdx, hits);

    for (const h of hits) {
      if (ALREADY_LOCAL_MEDIA_RE.test(h.src)) continue;
      if (!seenSource.has(h.src) && uniqueSources.length < maxImages) {
        seenSource.add(h.src);
        uniqueSources.push(h.src);
      }
    }
  }

  if (!lineHits.size) {
    return { markdown: text, importedCount: 0, missingCount: 0, failedRemoteCount: 0 };
  }

  const resolvedMap = new Map();
  let cursor = 0;

  const resolveOne = async (src) => {
    try {
      let dataUrl = null;
      const isRemote = REMOTE_URL_RE.test(src);
      const isData = DATA_IMAGE_RE.test(src);

      if (isData) {
        dataUrl = src.replace(/\s+/g, "");
      } else if (isRemote) {
        if (typeof fetchRemoteImage === "function") dataUrl = await fetchRemoteImage(src);
        if (!dataUrl) {
          resolvedMap.set(src, { url: src, status: "remote-fallback" });
          return;
        }
      } else {
        if (typeof resolveLocalImage === "function") dataUrl = await resolveLocalImage(src);
        if (!dataUrl) {
          resolvedMap.set(src, { url: null, status: "missing" });
          return;
        }
      }

      if (typeof uploadDataUrl === "function") {
        const uploadedUrl = await uploadDataUrl(dataUrl);
        if (uploadedUrl) {
          resolvedMap.set(src, { url: uploadedUrl, status: "imported" });
          return;
        }
      } else {
        resolvedMap.set(src, { url: dataUrl, status: "imported" });
        return;
      }

      resolvedMap.set(src, {
        url: isRemote ? src : null,
        status: isRemote ? "remote-fallback" : "missing",
      });
    } catch {
      const isRemote = REMOTE_URL_RE.test(src);
      resolvedMap.set(src, {
        url: isRemote ? src : null,
        status: isRemote ? "remote-fallback" : "missing",
      });
    }
  };

  const workers = Array.from(
    { length: Math.min(UPLOAD_CONCURRENCY, uniqueSources.length) },
    async () => {
      while (cursor < uniqueSources.length) {
        const src = uniqueSources[cursor++];
        await resolveOne(src);
      }
    },
  );
  await Promise.all(workers);

  let importedCount = 0;
  let missingCount = 0;
  let failedRemoteCount = 0;

  for (const [lineIdx, hits] of lineHits.entries()) {
    const line = lines[lineIdx];
    let out = "";
    let last = 0;
    for (const h of hits) {
      out += line.slice(last, h.start);
      last = h.end;

      if (ALREADY_LOCAL_MEDIA_RE.test(h.src)) {
        out += (h.kind === "html" || h.kind === "obsidian")
          ? "![" + escapeMdAlt(h.alt) + "](" + h.src + ")"
          : line.slice(h.start, h.end);
        continue;
      }

      const res = resolvedMap.get(h.src);
      if (res && res.status === "imported" && res.url) {
        importedCount++;
        out += "![" + escapeMdAlt(h.alt) + "](" + res.url + ")";
      } else if (res && res.status === "remote-fallback" && res.url) {
        failedRemoteCount++;
        out += h.kind === "html"
          ? "![" + escapeMdAlt(h.alt) + "](" + res.url + ")"
          : line.slice(h.start, h.end);
      } else {
        missingCount++;
        out += line.slice(h.start, h.end);
      }
    }
    out += line.slice(last);
    lines[lineIdx] = out;
  }

  return { markdown: lines.join("\n"), importedCount, missingCount, failedRemoteCount };
}

/* 浏览器/桌面端：把 dataUrl 落盘到 /api/upload_image，返回 /images/img-xxx.ext */
export async function uploadImageDataUrl(dataUrl) {
  const tok = typeof localStorage !== "undefined" ? (localStorage.getItem("alongside_bridge_token") || "") : "";
  const res = await fetch("/api/upload_image", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Alongside-Token": tok },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ dataUrl }),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data && typeof data.url === "string" && data.url ? data.url : null;
}

/* 浏览器/桌面端：抓取远程 http/https 图片并转为 dataUrl */
export async function fetchRemoteImageDataUrl(url) {
  if (typeof window !== "undefined" && typeof window.__alongsideFetchImage === "function") {
    try {
      const d = await window.__alongsideFetchImage(url);
      if (d && DATA_IMAGE_RE.test(d)) return d;
    } catch {}
  }
  if (typeof fetch !== "function") return null;
  try {
    const res = await fetch(url, { mode: "cors", signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (!buf || !buf.byteLength || buf.byteLength > MAX_SINGLE_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(buf);
    const headerMime = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const mime =
      sniffImageMime(bytes, url) ||
      (/^image\/(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(headerMime)
        ? (headerMime === "image/jpg" ? "image/jpeg" : headerMime)
        : null);
    if (!mime) return null;
    return bytesToDataUrl(bytes, mime);
  } catch {
    return null;
  }
}
