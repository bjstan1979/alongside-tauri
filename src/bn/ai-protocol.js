/**
 * Alongside AI Block Protocol
 * Reference: docs/block_design.md (AI Block Protocol v0.1)
 *
 * Core Invariants:
 * 1. Agent expresses intent; runtime owns rendering, layout, and persistence.
 * 2. Human and AI manipulate the same semantic object.
 * 3. Agent touches only semantic tree hierarchy; manual layout / drag offsets must be preserved independently.
 *
 * 模块状态（2026-09 决策，详见 docs/design-decisions.md §11）：
 * - 投影层（bnBlockToProto/protoBlockToBN/applyProtoPatch）在产：__alongsideBN 协议工具面使用中。
 * - 事务引擎（AIProtocolEngine / propose / commit / undo）已于 2026-10-18 归档到
 *   独立分支 archive/ai-protocol-engine-2026-10-18；master 只保留投影层，
 *   不再维护第二套事务系统。重启前先读 docs/design-decisions.md §11。
 */

// ============================================================================
// BN ↔ Protocol Block Projection (BlockNote block shape ↔ {id, type, data})
// ============================================================================

/** BN block → 协议块。includeData=false 时只回 {id, type}。 */
function bnBlockToProto(b, includeData = true) {
  /* 源码型块（diagram/mindmap）的正文提取要还原硬换行节点为 "\n"（普通文本不受影响） */
  const srcText = (c) =>
    Array.isArray(c)
      ? c.map((x) => (typeof x?.text === "string" ? x.text : (String(x?.type || "").includes("break") ? "\n" : ""))).join("")
      : String(c || "");
  const plain = (c) =>
    Array.isArray(c) ? c.map((x) => x.text || "").join("") : String(c || "");
  const out = { id: b.id, type: b.type };
  if (!includeData) return out;
  if (b.type === "heading") out.data = { text: plain(b.content), level: b.props.level || 1 };
  else if (b.type === "checkListItem") out.data = { text: plain(b.content), checked: !!b.props.checked };
  else if (b.type === "diagram") out.data = { engine: b.props.engine || "mermaid", source: srcText(b.content) };
  else if (b.type === "mindmap") out.data = { text: srcText(b.content) };
  else if (b.type === "image") out.data = { url: b.props.url || "", caption: b.props.caption || "" };
  else if (b.type === "codeBlock") out.data = { text: plain(b.content), language: b.props.language || "" };
  else if (b.type === "table")
    out.data = {
      rows: (b.content && b.content.rows ? b.content.rows : []).map((r) =>
        r.cells.map((c) => { const parts = Array.isArray(c) ? c : c?.content; return Array.isArray(parts) ? parts.map((x) => x.text || "").join("") : ""; })
      ),
    };
  else if (b.type === "quote") out.data = { text: plain(b.content) };
  else if (b.type === "bulletListItem" || b.type === "numberedListItem") out.data = { text: plain(b.content) };
  else out.data = { text: plain(b.content) };
  if (b.children && b.children.length) out.children = b.children.map((x) => bnBlockToProto(x, includeData));
  return out;
}

/** 协议块 → BN block。keepId 传入时保留原 id（updateBlock 身份保持）。 */
function protoBlockToBN(p, keepId) {
  const data = p.data || {};
  let out = null;
  if (p.type === "heading") out = { type: "heading", props: { level: data.level || 1 }, content: data.text || "" };
  else if (p.type === "checkListItem") out = { type: "checkListItem", props: { checked: !!data.checked }, content: data.text || "" };
  else if (p.type === "diagram") out = { type: "diagram", props: { engine: data.engine || "mermaid" }, content: data.source || data.text || "" };
  else if (p.type === "mindmap") out = { type: "mindmap", content: data.text || data.source || "" };
  else if (p.type === "image") out = { type: "image", props: { url: data.url || "", caption: data.caption || "" } };
  else if (p.type === "codeBlock") out = { type: "codeBlock", props: { language: data.language || "" }, content: data.text || "" };
  else if (p.type === "quote") out = { type: "quote", content: data.text || "" };
  else if (p.type === "bulletListItem") out = { type: "bulletListItem", content: data.text || "" };
  else if (p.type === "numberedListItem") out = { type: "numberedListItem", content: data.text || "" };
  else if (p.type === "table") {
    // 表格往返：bnBlockToProto 投影出 data.rows（string[][]），反向必须重建 BN 表格结构。
    // 之前落到段落兜底会把整张表销毁成空段落（update_block 打任何 patch 即丢数据）。
    const rows = Array.isArray(data.rows) ? data.rows : [];
    out = {
      type: "table",
      content: {
        type: "tableContent",
        rows: rows.map((r) => {
          const cells = Array.isArray(r) ? r : r && Array.isArray(r.cells) ? r.cells : [];
          return {
            type: "tableRow",
            cells: cells.map((c) => {
              const text = Array.isArray(c) ? c.map((x) => x.text || "").join("") : String(c ?? "");
              return { type: "tableCell", content: text ? [{ type: "text", text, styles: {} }] : [] };
            }),
          };
        }),
      },
    };
  }
  else if (p.type === "divider") out = { type: "divider" };
  else if (p.type === "todo") out = { type: "checkListItem", props: { checked: !!data.checked }, content: data.text || "" };
  else if (p.type === "paragraph" || !p.type) out = { type: "paragraph", content: data.text || "" };
  else if (hasBlock(p.type)) throw new Error("protoBlockToBN: 未实现反投影的块类型：" + p.type);
  else out = { type: "paragraph", content: data.text || data.source || "" };
  if (Array.isArray(p.children)) out.children = p.children.map(c => protoBlockToBN(c, c.id));
  if (keepId) out.id = keepId;
  return out;
}

/** patch 深路径（data.text / data.checked / props.level...）应用到协议块。 */
function applyProtoPatch(protoBlock, patch) {
  for (const [path, value] of Object.entries(patch || {})) {
    /* patch 键来自 agent：裸 __proto__/constructor/prototype 键拒绝（非点路径直接赋值同样可污染原型） */
    if (path.split('.').some(key => key === '__proto__' || key === 'constructor' || key === 'prototype')) {
      throw new Error("applyProtoPatch: 禁止的原型键：" + path);
    }
    if (path.startsWith("data.")) {
      const key = path.slice(5);
      if (!protoBlock.data) protoBlock.data = {};
      protoBlock.data[key] = value;
    } else if (path.startsWith("props.")) {
      const key = path.slice(6);
      if (!protoBlock.props) protoBlock.props = {};
      protoBlock.props[key] = value;
    } else protoBlock[path] = value;
  }
  return protoBlock;
}

// ============================================================================
// Utilities & Errors
// ============================================================================

function deepClone(obj) {
  if (obj === undefined) return undefined;
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(obj);
    } catch {
      // Fallback for objects with functions or non-cloneable props
    }
  }
  return JSON.parse(JSON.stringify(obj));
}

function generateId(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function getByPath(obj, path) {
  if (!obj || !path) return undefined;
  const parts = Array.isArray(path) ? path : String(path).split(".");
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

function setByPath(obj, path, value) {
  if (!obj || !path) return obj;
  const parts = Array.isArray(path) ? path : String(path).split(".");
  /* 原型污染防护：路径来自 agent tool call（不可信输入），__proto__/constructor 段会解析到 Object.prototype 并全局写入 */
  if (parts.some(p => p === "__proto__" || p === "constructor" || p === "prototype")) {
    throw new Error("setByPath: 禁止的原型键路径：" + parts.join("."));
  }
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (cur[p] == null || typeof cur[p] !== "object") {
      cur[p] = {};
    }
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

class VersionConflictError extends Error {
  constructor(blockId, expectedVersion, currentVersion) {
    super(
      `Version conflict on block "${blockId}": expected version ${expectedVersion}, but current version is ${currentVersion}`
    );
    this.name = "VersionConflictError";
    this.error = "version_conflict";
    this.code = "version_conflict";
    this.blockId = blockId;
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

function checkAndIncrementVersion(block, expectedVersion) {
  if (!block) return;
  const currentVersion = block.version != null ? block.version : 1;
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (expectedVersion !== currentVersion) {
      throw new VersionConflictError(block.id, expectedVersion, currentVersion);
    }
  }
  block.version = currentVersion + 1;
  if (!block.meta) block.meta = {};
  block.meta.updatedAt = new Date().toISOString();
  return block.version;
}

// ============================================================================
// Section 18: Component Registry
// ============================================================================

const registry = new Map();

function registerBlock({
  type,
  schema,
  renderer = null,
  editor = null,
  ai = { readable: true, creatable: true, editable: true },
  toAIContext = null,
  defaultData = () => ({}),
}) {
  if (!type || typeof type !== "string") {
    throw new Error("Block type must be a non-empty string");
  }
  registry.set(type, {
    type,
    schema,
    renderer,
    editor,
    ai: {
      readable: ai.readable !== false,
      creatable: ai.creatable !== false,
      editable: ai.editable !== false,
    },
    toAIContext,
    defaultData,
  });
  return registry.get(type);
}

function getBlockDefinition(type) {
  return registry.get(type) || null;
}

function hasBlock(type) {
  return registry.has(type);
}

function unregisterBlock(type) {
  return registry.delete(type);
}

function getAllBlockTypes() {
  return Array.from(registry.keys());
}

function getAIBlockTypes(filter = {}) {
  const result = [];
  for (const [type, def] of registry.entries()) {
    let match = true;
    if (filter.readable !== undefined && def.ai.readable !== filter.readable) match = false;
    if (filter.creatable !== undefined && def.ai.creatable !== filter.creatable) match = false;
    if (filter.editable !== undefined && def.ai.editable !== filter.editable) match = false;
    if (match) result.push(type);
  }
  return result;
}

// ============================================================================
// Section 19: AI Context Extraction
// Strips layout coordinates, viewport, internal DOM state, CSS, React props
// Returns clean semantic summaries to preserve model context tokens.
// ============================================================================

function toAIContext(block) {
  if (!block || typeof block !== "object") return null;

  const base = {
    id: block.id,
    type: block.type,
    version: block.version || 1,
  };

  // 1. Check custom registered block extractor
  const def = getBlockDefinition(block.type);
  if (def && typeof def.toAIContext === "function") {
    return def.toAIContext(block);
  }

  // 2. Built-in block extractors
  switch (block.type) {
    case "paragraph": {
      const text =
        typeof block.data?.text === "string"
          ? block.data.text
          : Array.isArray(block.content)
            ? block.content.map((c) => c.text || "").join("")
            : String(block.content || "");
      return {
        ...base,
        content: { text },
      };
    }

    case "heading": {
      const text =
        typeof block.data?.text === "string"
          ? block.data.text
          : Array.isArray(block.content)
            ? block.content.map((c) => c.text || "").join("")
            : String(block.content || "");
      const level = block.props?.level || block.data?.level || 1;
      return {
        ...base,
        content: { level, text },
      };
    }

    case "todo": {
      const rawItems = block.data?.items || block.items || [];
      const items = rawItems.map((it) => ({
        id: it.id,
        text: it.text,
        checked: !!it.checked,
      }));
      const doneCount = items.filter((it) => it.checked).length;
      return {
        ...base,
        summary: `待办清单：${doneCount}/${items.length} 已完成`,
        content: { items },
      };
    }

    case "table": {
      const rawCols = block.data?.columns || [];
      const rawRows = block.data?.rows || [];
      const columns = rawCols.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type || "text",
      }));
      const rows = rawRows.map((r) => ({
        id: r.id,
        cells: deepClone(r.cells || {}),
      }));
      return {
        ...base,
        summary: `表格：${rows.length} 行 ${columns.length} 列`,
        content: { columns, rows },
      };
    }

    case "image": {
      const assetId = block.data?.assetId || null;
      const caption = block.data?.caption || "";
      const alt = block.data?.alt || "";
      return {
        ...base,
        summary: caption || alt || "图片",
        content: { assetId, caption, alt },
      };
    }

    case "divider": {
      return { ...base };
    }

    default: {
      // General fallback: clone and strip known layout/UI properties
      const cleaned = deepClone(block.data || {});
      delete cleaned.layoutOverrides;
      delete cleaned.viewport;
      delete cleaned.zoom;
      delete cleaned.pan;
      delete cleaned.dom;
      delete cleaned.coordinates;
      return {
        ...base,
        content: cleaned,
      };
    }
  }
}

function documentToAIContext(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks.map(toAIContext).filter(Boolean);
}

// ============================================================================
// Core Block Registration Defaults (Section 3 & 18)
// ============================================================================

function initDefaultBlocks() {
  registry.clear();

  const coreTypes = [
    "paragraph",
    "heading",
    "quote",
    "callout",
    "todo",
    "table",
    "image",
    "divider",
  ];

  for (const type of coreTypes) {
    registerBlock({
      type,
      schema: null,
      ai: { readable: true, creatable: true, editable: true },
      toAIContext: null, // uses built-in dispatcher in toAIContext
    });
  }
}
initDefaultBlocks();

function resetRegistry() {
  initDefaultBlocks();
}

// ============================================================================
// Exports
// ============================================================================

const AIProtocol = {
  // Registry
  registerBlock,
  getBlockDefinition,
  hasBlock,
  unregisterBlock,
  getAllBlockTypes,
  getAIBlockTypes,
  resetRegistry,

  // AI Context Extraction
  toAIContext,
  documentToAIContext,

  // Concurrency & Optimistic Versioning
  VersionConflictError,
  checkAndIncrementVersion,

  bnBlockToProto,
  protoBlockToBN,
  applyProtoPatch,
};

export default AIProtocol;
export {
  registerBlock,
  getBlockDefinition,
  hasBlock,
  unregisterBlock,
  getAllBlockTypes,
  getAIBlockTypes,
  resetRegistry,
  toAIContext,
  documentToAIContext,
  VersionConflictError,
  checkAndIncrementVersion,
  bnBlockToProto,
  protoBlockToBN,
  applyProtoPatch,
};
