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
 * - 事务引擎（§20-22 AIProtocolEngine，propose/commit/undo）已冻结未接线：
 *   生产编辑链路走 island.jsx 的 applyWorkspaceOps（快照回滚），两者平行。冻结期间
 *   引擎不得改动；若要启用须先做双轨合并设计，不要带两套事务系统上线。
 * - test/ai-protocol.test.js 是引擎重启时的安全网，冻结期间也保持全绿。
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
        r.cells.map((c) => (Array.isArray(c.content) ? c.content.map((x) => x.text || "").join("") : ""))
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
// Sections 10, 11, 12: Mindmap Semantic Operations
// Invariant: Agent touches only semantic tree hierarchy.
// Human manual layout/drag offsets (layoutOverrides) must be preserved.
// ============================================================================

function extractMindmapRoot(blockOrTree) {
  if (!blockOrTree) return null;
  if (blockOrTree.data && blockOrTree.data.root) return blockOrTree.data.root;
  if (blockOrTree.root) return blockOrTree.root;
  if (blockOrTree.id && blockOrTree.text !== undefined) return blockOrTree;
  return null;
}

function findMindmapNode(root, nodeId) {
  if (!root || !nodeId) return null;
  if (root.id === nodeId) {
    return { node: root, parent: null, index: -1 };
  }
  const queue = [{ node: root, parent: null, index: -1 }];
  while (queue.length > 0) {
    const cur = queue.shift();
    const children = cur.node.children || [];
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.id === nodeId) {
        return { node: child, parent: cur.node, index: i };
      }
      if (child.children && child.children.length > 0) {
        queue.push({ node: child, parent: cur.node, index: i });
      }
    }
  }
  return null;
}

function collectSubtreeIds(node) {
  const ids = new Set();
  if (!node) return ids;
  ids.add(node.id);
  const queue = [node];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur.children) {
      for (const ch of cur.children) {
        ids.add(ch.id);
        queue.push(ch);
      }
    }
  }
  return ids;
}

function countMindmapNodes(node) {
  if (!node) return 0;
  let count = 1;
  if (Array.isArray(node.children)) {
    for (const ch of node.children) {
      count += countMindmapNodes(ch);
    }
  }
  return count;
}

/**
 * Layout Overrides Management (Human manual layout preservation)
 */
function getNodeLayoutOverride(block, nodeId) {
  return (
    block?.runtimeState?.layoutOverrides?.[nodeId] ||
    block?.data?.layoutOverrides?.[nodeId] ||
    null
  );
}

function setNodeLayoutOverride(block, nodeId, coords) {
  if (!block) return;
  if (!block.runtimeState) block.runtimeState = {};
  if (!block.runtimeState.layoutOverrides) block.runtimeState.layoutOverrides = {};
  block.runtimeState.layoutOverrides[nodeId] = { x: coords.x, y: coords.y };
}

function clearNodeLayoutOverride(block, nodeId) {
  if (block?.runtimeState?.layoutOverrides) {
    delete block.runtimeState.layoutOverrides[nodeId];
  }
  if (block?.data?.layoutOverrides) {
    delete block.data.layoutOverrides[nodeId];
  }
}

/**
 * mindmap_add_node
 */
function mindmap_add_node(blockOrTree, { parentId, text, style, id, expectedVersion } = {}) {
  if (!parentId) throw new Error("mindmap_add_node: parentId is required");
  if (text === undefined || text === null) throw new Error("mindmap_add_node: text is required");

  // Check version if applied on a block —— 延迟到全部语义校验通过、首个真实变更前：
  // 失败的调用不消耗 expectedVersion，否则拒绝后重试必撞假冲突
  if (blockOrTree && blockOrTree.type === "mindmap") {
    const root0 = extractMindmapRoot(blockOrTree);
    if (!root0) throw new Error("mindmap_add_node: root not found in mindmap block");
    const t0 = findMindmapNode(root0, parentId);
    if (!t0) throw new Error(`mindmap_add_node: parent node "${parentId}" not found`);
    checkAndIncrementVersion(blockOrTree, expectedVersion);
  }

  const root = extractMindmapRoot(blockOrTree);
  if (!root) throw new Error("mindmap_add_node: root not found in mindmap block");

  const target = findMindmapNode(root, parentId);
  if (!target) throw new Error(`mindmap_add_node: parent node "${parentId}" not found`);

  const newNode = {
    id: id || generateId("n"),
    text: String(text),
    children: [],
  };
  if (style) {
    newNode.style = deepClone(style);
  }

  if (!Array.isArray(target.node.children)) {
    target.node.children = [];
  }
  target.node.children.push(newNode);

  return {
    ok: true,
    node: newNode,
    block: blockOrTree,
  };
}

/**
 * mindmap_update_node
 */
function mindmap_update_node(blockOrTree, { nodeId, patch = {}, expectedVersion } = {}) {
  if (!nodeId) throw new Error("mindmap_update_node: nodeId is required");

  // 版本校验延迟到找到目标节点后（语义校验通过、首个变更前）
  if (blockOrTree && blockOrTree.type === "mindmap") {
    const root0 = extractMindmapRoot(blockOrTree);
    if (!root0) throw new Error("mindmap_update_node: root not found in mindmap block");
    const t0 = findMindmapNode(root0, nodeId);
    if (!t0) throw new Error(`mindmap_update_node: node "${nodeId}" not found`);
    checkAndIncrementVersion(blockOrTree, expectedVersion);
  }

  const root = extractMindmapRoot(blockOrTree);
  if (!root) throw new Error("mindmap_update_node: root not found in mindmap block");

  const target = findMindmapNode(root, nodeId);
  if (!target) throw new Error(`mindmap_update_node: node "${nodeId}" not found`);

  if (patch.text !== undefined) {
    target.node.text = String(patch.text);
  }
  if (patch.style !== undefined) {
    target.node.style = Object.assign({}, target.node.style, patch.style);
  }

  return {
    ok: true,
    node: target.node,
    block: blockOrTree,
  };
}

/**
 * mindmap_delete_node
 */
function mindmap_delete_node(blockOrTree, { nodeId, expectedVersion } = {}) {
  if (!nodeId) throw new Error("mindmap_delete_node: nodeId is required");

  if (blockOrTree && blockOrTree.type === "mindmap") {
    const root0 = extractMindmapRoot(blockOrTree);
    if (!root0) throw new Error("mindmap_delete_node: root not found in mindmap block");
    const t0 = findMindmapNode(root0, nodeId);
    if (!t0) throw new Error(`mindmap_delete_node: node "${nodeId}" not found`);
    if (!t0.parent) throw new Error(`mindmap_delete_node: cannot delete root node "${nodeId}"`);
    checkAndIncrementVersion(blockOrTree, expectedVersion);   // 延迟到语义校验通过后
  }

  const root = extractMindmapRoot(blockOrTree);
  if (!root) throw new Error("mindmap_delete_node: root not found in mindmap block");

  const target = findMindmapNode(root, nodeId);
  if (!target) throw new Error(`mindmap_delete_node: node "${nodeId}" not found`);
  if (!target.parent) throw new Error(`mindmap_delete_node: cannot delete root node "${nodeId}"`);

  // Remove from parent children
  target.parent.children.splice(target.index, 1);

  // Invariant: human manual layout of sibling/other nodes is completely untouched.
  // Optional cleanup of deleted node's own layout override if stored in block
  clearNodeLayoutOverride(blockOrTree, nodeId);

  return {
    ok: true,
    deletedNode: target.node,
    block: blockOrTree,
  };
}

/**
 * mindmap_move_node
 */
function mindmap_move_node(blockOrTree, { nodeId, newParentId, afterNodeId, expectedVersion } = {}) {
  if (!nodeId) throw new Error("mindmap_move_node: nodeId is required");
  if (!newParentId) throw new Error("mindmap_move_node: newParentId is required");

  if (blockOrTree && blockOrTree.type === "mindmap") {
    const root0 = extractMindmapRoot(blockOrTree);
    if (!root0) throw new Error("mindmap_move_node: root not found in mindmap block");
    const t0 = findMindmapNode(root0, nodeId);
    if (!t0) throw new Error(`mindmap_move_node: node "${nodeId}" not found`);
    if (!t0.parent) throw new Error(`mindmap_move_node: cannot move root node "${nodeId}"`);
    checkAndIncrementVersion(blockOrTree, expectedVersion);   // 延迟到环检测等语义校验前不再提前消耗
  }

  const root = extractMindmapRoot(blockOrTree);
  if (!root) throw new Error("mindmap_move_node: root not found in mindmap block");

  const target = findMindmapNode(root, nodeId);
  if (!target) throw new Error(`mindmap_move_node: node "${nodeId}" not found`);
  if (!target.parent) throw new Error(`mindmap_move_node: cannot move root node "${nodeId}"`);

  // Cycle prevention: newParentId must not be inside target node's subtree
  const subtreeIds = collectSubtreeIds(target.node);
  if (subtreeIds.has(newParentId)) {
    throw new Error(
      `mindmap_move_node: Cycle detected. Cannot move node "${nodeId}" into its own descendant "${newParentId}"`
    );
  }

  const newParentTarget = findMindmapNode(root, newParentId);
  if (!newParentTarget) {
    throw new Error(`mindmap_move_node: new parent "${newParentId}" not found`);
  }

  // Detach from current parent
  target.parent.children.splice(target.index, 1);

  // Ensure new parent has children array
  if (!Array.isArray(newParentTarget.node.children)) {
    newParentTarget.node.children = [];
  }

  // Insert into new parent
  if (afterNodeId) {
    const afterIdx = newParentTarget.node.children.findIndex((ch) => ch.id === afterNodeId);
    if (afterIdx !== -1) {
      newParentTarget.node.children.splice(afterIdx + 1, 0, target.node);
    } else {
      newParentTarget.node.children.push(target.node);
    }
  } else {
    newParentTarget.node.children.push(target.node);
  }

  // Invariant: human manual layout of other nodes is completely untouched.
  return {
    ok: true,
    block: blockOrTree,
  };
}

// ============================================================================
// Section 16: Flowchart Schema, Tools & Converters
// ============================================================================

function extractFlowchartData(blockOrData) {
  if (!blockOrData) return null;
  if (blockOrData.data && Array.isArray(blockOrData.data.nodes)) return blockOrData.data;
  if (Array.isArray(blockOrData.nodes)) return blockOrData;
  return null;
}

function flowchart_add_node(blockOrData, { id, text, kind = "process", expectedVersion } = {}) {
  if (text === undefined || text === null) throw new Error("flowchart_add_node: text is required");
  const data0 = extractFlowchartData(blockOrData);
  if (blockOrData && blockOrData.type === "flowchart") {
    if (!data0) throw new Error("flowchart_add_node: invalid flowchart data");
    checkAndIncrementVersion(blockOrData, expectedVersion);   // 延迟到数据校验通过后
  }
  const data = extractFlowchartData(blockOrData);
  if (!data) throw new Error("flowchart_add_node: invalid flowchart data");

  const newNode = {
    id: id || generateId("fn"),
    text: String(text),
    kind: ["process", "decision", "start", "end"].includes(kind) ? kind : "process",
  };
  data.nodes.push(newNode);
  return { ok: true, node: newNode, block: blockOrData };
}

function flowchart_update_node(blockOrData, { nodeId, patch = {}, expectedVersion } = {}) {
  if (!nodeId) throw new Error("flowchart_update_node: nodeId is required");
  const data0 = extractFlowchartData(blockOrData);
  if (blockOrData && blockOrData.type === "flowchart") {
    if (!data0) throw new Error("flowchart_update_node: invalid flowchart data");
    if (!data0.nodes.some((n) => n.id === nodeId)) throw new Error(`flowchart_update_node: node "${nodeId}" not found`);
    checkAndIncrementVersion(blockOrData, expectedVersion);
  }
  const data = extractFlowchartData(blockOrData);
  if (!data) throw new Error("flowchart_update_node: invalid flowchart data");

  const node = data.nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`flowchart_update_node: node "${nodeId}" not found`);

  if (patch.text !== undefined) node.text = String(patch.text);
  if (patch.kind !== undefined) {
    node.kind = ["process", "decision", "start", "end"].includes(patch.kind) ? patch.kind : node.kind;
  }
  return { ok: true, node, block: blockOrData };
}

function flowchart_delete_node(blockOrData, { nodeId, expectedVersion } = {}) {
  if (!nodeId) throw new Error("flowchart_delete_node: nodeId is required");
  const data0 = extractFlowchartData(blockOrData);
  if (blockOrData && blockOrData.type === "flowchart") {
    if (!data0) throw new Error("flowchart_delete_node: invalid flowchart data");
    if (!data0.nodes.some((n) => n.id === nodeId)) throw new Error(`flowchart_delete_node: node "${nodeId}" not found`);
    checkAndIncrementVersion(blockOrData, expectedVersion);
  }
  const data = extractFlowchartData(blockOrData);
  if (!data) throw new Error("flowchart_delete_node: invalid flowchart data");

  const idx = data.nodes.findIndex((n) => n.id === nodeId);
  if (idx === -1) throw new Error(`flowchart_delete_node: node "${nodeId}" not found`);
  const [deletedNode] = data.nodes.splice(idx, 1);

  // Cascade delete connected edges
  if (Array.isArray(data.edges)) {
    data.edges = data.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
  }

  // Remove manual layout override if present
  clearNodeLayoutOverride(blockOrData, nodeId);

  return { ok: true, deletedNode, block: blockOrData };
}

function flowchart_add_edge(blockOrData, { id, from, to, label, expectedVersion } = {}) {
  if (!from || !to) throw new Error("flowchart_add_edge: from and to are required");
  const data0 = extractFlowchartData(blockOrData);
  if (blockOrData && blockOrData.type === "flowchart") {
    if (!data0) throw new Error("flowchart_add_edge: invalid flowchart data");
    if (!data0.nodes.some((n) => n.id === from) || !data0.nodes.some((n) => n.id === to)) throw new Error(`flowchart_add_edge: source 或 target 节点不存在`);
    checkAndIncrementVersion(blockOrData, expectedVersion);
  }
  const data = extractFlowchartData(blockOrData);
  if (!data) throw new Error("flowchart_add_edge: invalid flowchart data");

  const fromNode = data.nodes.find((n) => n.id === from);
  const toNode = data.nodes.find((n) => n.id === to);
  if (!fromNode) throw new Error(`flowchart_add_edge: source node "${from}" not found`);
  if (!toNode) throw new Error(`flowchart_add_edge: target node "${to}" not found`);

  const newEdge = {
    id: id || generateId("fe"),
    from,
    to,
    ...(label ? { label: String(label) } : {}),
  };
  if (!Array.isArray(data.edges)) data.edges = [];
  data.edges.push(newEdge);
  return { ok: true, edge: newEdge, block: blockOrData };
}

function flowchart_delete_edge(blockOrData, { edgeId, expectedVersion } = {}) {
  if (!edgeId) throw new Error("flowchart_delete_edge: edgeId is required");
  const data0 = extractFlowchartData(blockOrData);
  if (blockOrData && blockOrData.type === "flowchart") {
    if (!data0 || !Array.isArray(data0.edges)) throw new Error("flowchart_delete_edge: invalid flowchart data");
    if (!data0.edges.some((e) => e.id === edgeId)) throw new Error(`flowchart_delete_edge: edge "${edgeId}" not found`);
    checkAndIncrementVersion(blockOrData, expectedVersion);
  }
  const data = extractFlowchartData(blockOrData);
  if (!data || !Array.isArray(data.edges)) throw new Error("flowchart_delete_edge: invalid flowchart data");

  const idx = data.edges.findIndex((e) => e.id === edgeId);
  if (idx === -1) throw new Error(`flowchart_delete_edge: edge "${edgeId}" not found`);
  const [deletedEdge] = data.edges.splice(idx, 1);
  return { ok: true, deletedEdge, block: blockOrData };
}

/**
 * Runtime Converter: Flowchart -> Mermaid
 */
function flowchartToMermaid(flowchartData) {
  const data = extractFlowchartData(flowchartData) || { nodes: [], edges: [] };
  const lines = ["flowchart TD"];

  for (const node of data.nodes || []) {
    const textSafe = String(node.text || "").replace(/"/g, "'");
    switch (node.kind) {
      case "start":
      case "end":
        lines.push(`  ${node.id}(["${textSafe}"])`);
        break;
      case "decision":
        lines.push(`  ${node.id}{"${textSafe}"}`);
        break;
      case "process":
      default:
        lines.push(`  ${node.id}["${textSafe}"]`);
        break;
    }
  }

  for (const edge of data.edges || []) {
    if (edge.label) {
      const labelSafe = String(edge.label).replace(/"/g, "'");
      lines.push(`  ${edge.from} -->|${labelSafe}| ${edge.to}`);
    } else {
      lines.push(`  ${edge.from} --> ${edge.to}`);
    }
  }

  return lines.join("\n");
}

/**
 * Runtime Converter: Flowchart -> Graphviz DOT
 */
function flowchartToGraphviz(flowchartData) {
  const data = extractFlowchartData(flowchartData) || { nodes: [], edges: [] };
  const lines = [
    "digraph Flowchart {",
    "  rankdir=TB;",
    '  node [fontname="sans-serif", fontsize=10];',
  ];

  for (const node of data.nodes || []) {
    const textSafe = String(node.text || "").replace(/"/g, '\\"');
    let shape = "box";
    if (node.kind === "start" || node.kind === "end") shape = "ellipse";
    else if (node.kind === "decision") shape = "diamond";
    lines.push(`  "${node.id}" [label="${textSafe}", shape=${shape}];`);
  }

  for (const edge of data.edges || []) {
    if (edge.label) {
      const labelSafe = String(edge.label).replace(/"/g, '\\"');
      lines.push(`  "${edge.from}" -> "${edge.to}" [label="${labelSafe}"];`);
    } else {
      lines.push(`  "${edge.from}" -> "${edge.to}";`);
    }
  }

  lines.push("}");
  return lines.join("\n");
}

/**
 * Runtime Converter: Flowchart -> Layout Representation (e.g. for React Flow)
 * Preserves user manual layoutOverrides while calculating auto coordinates for others.
 */
function flowchartToLayout(flowchartData, layoutOverrides = {}) {
  const data = extractFlowchartData(flowchartData) || { nodes: [], edges: [] };
  const nodes = data.nodes || [];
  const edges = data.edges || [];

  // Compute topological rank / vertical layer placement for automatic coordinates
  const inDegree = new Map();
  const adj = new Map();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (inDegree.has(e.to)) inDegree.set(e.to, inDegree.get(e.to) + 1);
    if (adj.has(e.from)) adj.get(e.from).push(e.to);
  }

  // BFS layering
  const layers = new Map();
  const queue = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(id);
      layers.set(id, 0);
    }
  }
  if (queue.length === 0 && nodes.length > 0) {
    queue.push(nodes[0].id);
    layers.set(nodes[0].id, 0);
  }

  while (queue.length > 0) {
    const curr = queue.shift();
    const curLayer = layers.get(curr) || 0;
    for (const neighbor of adj.get(curr) || []) {
      // 首达分层：每个节点只入队一次。若允许重复抬层（layers.get(n) < cur+1），
      // 带环的边会互相推高层级，队列永不排空——调用即挂死。
      if (!layers.has(neighbor)) {
        layers.set(neighbor, curLayer + 1);
        queue.push(neighbor);
      }
    }
  }

  // Fallback for unvisited disconnected components
  for (const n of nodes) {
    if (!layers.has(n.id)) layers.set(n.id, 0);
  }

  // Group nodes by layer to space them out horizontally
  const layerGroups = new Map();
  for (const n of nodes) {
    const layer = layers.get(n.id);
    if (!layerGroups.has(layer)) layerGroups.set(layer, []);
    layerGroups.get(layer).push(n);
  }

  const layoutNodes = nodes.map((node) => {
    // 1. If manual override exists, preserve it completely
    if (layoutOverrides && layoutOverrides[node.id]) {
      return {
        id: node.id,
        text: node.text,
        kind: node.kind,
        position: { x: layoutOverrides[node.id].x, y: layoutOverrides[node.id].y },
        isManualLayout: true,
      };
    }

    // 2. Otherwise use calculated auto coordinates
    const layer = layers.get(node.id) || 0;
    const group = layerGroups.get(layer) || [node];
    const indexInGroup = group.findIndex((x) => x.id === node.id);
    const totalInGroup = group.length;

    const x = 250 + (indexInGroup - (totalInGroup - 1) / 2) * 180;
    const y = 50 + layer * 120;

    return {
      id: node.id,
      text: node.text,
      kind: node.kind,
      position: { x, y },
      isManualLayout: false,
    };
  });

  const layoutEdges = edges.map((e) => ({
    id: e.id,
    source: e.from,
    target: e.to,
    label: e.label,
  }));

  return { nodes: layoutNodes, edges: layoutEdges };
}

// ============================================================================
// Section 17: Chart Schema & Converters
// Converts clean semantic chart data into complete ECharts configuration
// ============================================================================

function validateChartData(chartData) {
  if (!chartData || typeof chartData !== "object") {
    throw new Error("Chart data must be an object");
  }
  const validTypes = ["bar", "line", "pie", "scatter", "radar"];
  if (!validTypes.includes(chartData.type)) {
    throw new Error(`Chart type must be one of: ${validTypes.join(", ")}`);
  }
  if (!Array.isArray(chartData.series) || chartData.series.length === 0) {
    throw new Error("Chart series must be a non-empty array");
  }
  for (let i = 0; i < chartData.series.length; i++) {
    const s = chartData.series[i];
    if (!Array.isArray(s.values) || !s.values.every(value => typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(`Chart series[${i}].values must be an array of numbers`);
    }
  }
  return true;
}

function chartToEChartsOption(chartData) {
  validateChartData(chartData);
  const { type, title, x = [], series = [] } = chartData;

  const option = {
    title: title ? { text: String(title), left: "center" } : undefined,
    tooltip: {},
    legend: undefined,
  };

  if (type === "bar" || type === "line") {
    option.tooltip = { trigger: "axis" };
    const seriesWithNames = series.filter((s) => s.name);
    if (seriesWithNames.length > 0) {
      option.legend = {
        data: series.map((s) => s.name || "系列"),
        bottom: 10,
      };
    }
    option.xAxis = {
      type: "category",
      data: Array.isArray(x) ? x : [],
    };
    option.yAxis = {
      type: "value",
    };
    option.series = series.map((s) => ({
      name: s.name,
      type,
      data: s.values,
    }));
    return option;
  }

  if (type === "pie") {
    option.tooltip = { trigger: "item" };
    option.legend = { orient: "vertical", left: "left" };
    const primarySeries = series[0] || { values: [] };
    const pieData = (x || []).map((label, idx) => ({
      name: String(label),
      value: primarySeries.values[idx] ?? 0,
    }));
    option.series = [
      {
        name: title || primarySeries.name || "占比",
        type: "pie",
        radius: "60%",
        data: pieData,
        emphasis: {
          itemStyle: {
            shadowBlur: 10,
            shadowOffsetX: 0,
            shadowColor: "rgba(0, 0, 0, 0.5)",
          },
        },
      },
    ];
    return option;
  }

  if (type === "scatter") {
    option.tooltip = { trigger: "item" };
    option.xAxis = { type: "value" };
    option.yAxis = { type: "value" };
    option.series = series.map((s) => ({
      name: s.name,
      type: "scatter",
      data: s.values,
    }));
    return option;
  }

  if (type === "radar") {
    option.tooltip = { trigger: "item" };
    option.radar = {
      indicator: (x || []).map((item) => ({ name: String(item) })),
    };
    option.series = [
      {
        type: "radar",
        data: series.map((s) => ({
          name: s.name,
          value: s.values,
        })),
      },
    ];
    return option;
  }

  return option;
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

    case "mindmap": {
      const root = extractMindmapRoot(block);
      if (!root) {
        return { ...base, summary: "空白思维导图", content: { root: null } };
      }
      const nodeCount = countMindmapNodes(root);
      // Prune subtree: only keep id, text, children (no layout/style/DOM)
      const pruneSubtree = (node) => {
        if (!node) return null;
        const res = { id: node.id, text: node.text };
        if (Array.isArray(node.children) && node.children.length > 0) {
          res.children = node.children.map(pruneSubtree);
        }
        return res;
      };
      return {
        ...base,
        summary: `${root.text}，共 ${nodeCount} 个节点`,
        content: {
          root: pruneSubtree(root),
        },
      };
    }

    case "flowchart": {
      const data = extractFlowchartData(block) || { nodes: [], edges: [] };
      const nodes = (data.nodes || []).map((n) => ({
        id: n.id,
        text: n.text,
        kind: n.kind || "process",
      }));
      const edges = (data.edges || []).map((e) => ({
        id: e.id,
        from: e.from,
        to: e.to,
        ...(e.label ? { label: e.label } : {}),
      }));
      return {
        ...base,
        summary: `流程图：${nodes.length} 个节点，${edges.length} 条连线`,
        content: { nodes, edges },
      };
    }

    case "chart": {
      const data = block.data || {};
      const type = data.type || "bar";
      const title = data.title || "";
      const series = (data.series || []).map((s) => ({
        name: s.name,
        values: s.values,
      }));
      return {
        ...base,
        summary: `${type} 图表${title ? `：${title}` : ""}，${series.length} 个系列`,
        content: {
          type,
          title,
          x: data.x || [],
          series,
        },
      };
    }

    case "quote":
    case "callout": {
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
    "mindmap",
    "flowchart",
    "chart",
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
// Sections 20, 21, 22: Concurrency, Change Preview & AI Undo Transaction
// ----------------------------------------------------------------------------
// ⚠️ FROZEN（2026-09 决策）：本节引擎未接入生产链路（编辑走 island.jsx applyWorkspaceOps）。
// 冻结期间不新增能力、不修小鲴；重启前先读 docs/design-decisions.md 对应条目做双轨合并设计。
// ============================================================================

class AIProtocolEngine {
  constructor(initialBlocks = []) {
    this.blocks = deepClone(initialBlocks);
    this.stagedTransactions = new Map();
    this.transactionHistory = [];
    this.undoStack = [];
    this.redoStack = [];

    // Ensure all blocks have version
    for (const b of this.blocks) {
      if (b.version == null) b.version = 1;
    }
  }

  getBlocks(ids) {
    if (!ids || ids.length === 0) return deepClone(this.blocks);
    const idSet = new Set(ids);
    return deepClone(this.blocks.filter((b) => idSet.has(b.id)));
  }

  getBlock(id) {
    const b = this.blocks.find((x) => x.id === id);
    return b ? deepClone(b) : null;
  }

  toAIContext() {
    return documentToAIContext(this.blocks);
  }

  // --------------------------------------------------------------------------
  // Atomic Operation Dispatcher (Internal execution)
  // --------------------------------------------------------------------------
  _executeOp(targetBlocks, op) {
    const { op: opName, expectedVersion } = op;
    const findTarget = (id) => targetBlocks.find((b) => b.id === id);

    switch (opName) {
      case "insert_block": {
        const { position = {}, block } = op;
        if (!block || !block.type) throw new Error("insert_block: block with type is required");
        const newBlock = deepClone(block);
        if (!newBlock.id) newBlock.id = generateId("block");
        if (newBlock.version == null) newBlock.version = 1;
        if (!newBlock.meta) newBlock.meta = {};
        newBlock.meta.createdAt = new Date().toISOString();

        if (position.before) {
          const idx = targetBlocks.findIndex((b) => b.id === position.before);
          if (idx !== -1) targetBlocks.splice(idx, 0, newBlock);
          else targetBlocks.unshift(newBlock);
        } else if (position.after) {
          const idx = targetBlocks.findIndex((b) => b.id === position.after);
          if (idx !== -1) targetBlocks.splice(idx + 1, 0, newBlock);
          else targetBlocks.push(newBlock);
        } else {
          targetBlocks.push(newBlock);
        }
        return { ok: true, block: newBlock };
      }

      case "update_block": {
        const { id, patch = {} } = op;
        const target = findTarget(id);
        if (!target) throw new Error(`update_block: target block "${id}" not found`);

        // 先校验 patch 键再消耗版本：拒绝性失败不 bump version（否则重试必撞假冲突）
        for (const path of Object.keys(patch)) {
          if (path === "__proto__" || path === "constructor" || path === "prototype") {
            throw new Error("update_block: 禁止的原型键：" + path);
          }
        }
        checkAndIncrementVersion(target, expectedVersion);

        // Apply path patch or shallow properties
        for (const [path, val] of Object.entries(patch)) {
          if (path.includes(".")) {
            setByPath(target, path, deepClone(val));
          } else {
            target[path] = deepClone(val);
          }
        }
        return { ok: true, block: target };
      }

      case "delete_block": {
        const { id } = op;
        const idx = targetBlocks.findIndex((b) => b.id === id);
        if (idx === -1) throw new Error(`delete_block: target block "${id}" not found`);

        checkAndIncrementVersion(targetBlocks[idx], expectedVersion);
        const [deleted] = targetBlocks.splice(idx, 1);
        return { ok: true, block: deleted };
      }

      case "move_block": {
        const { id, position = {} } = op;
        const idx = targetBlocks.findIndex((b) => b.id === id);
        if (idx === -1) throw new Error(`move_block: target block "${id}" not found`);

        const [item] = targetBlocks.splice(idx, 1);
        checkAndIncrementVersion(item, expectedVersion);

        if (position.before) {
          const destIdx = targetBlocks.findIndex((b) => b.id === position.before);
          if (destIdx !== -1) targetBlocks.splice(destIdx, 0, item);
          else targetBlocks.unshift(item);
        } else if (position.after) {
          const destIdx = targetBlocks.findIndex((b) => b.id === position.after);
          if (destIdx !== -1) targetBlocks.splice(destIdx + 1, 0, item);
          else targetBlocks.push(item);
        } else {
          targetBlocks.push(item);
        }
        return { ok: true, block: item };
      }

      case "transform_block": {
        const { id, targetType } = op;
        const target = findTarget(id);
        if (!target) throw new Error(`transform_block: target block "${id}" not found`);

        checkAndIncrementVersion(target, expectedVersion);
        const oldType = target.type;
        target.type = targetType;

        // Perform semantic transformation
        if (targetType === "mindmap") {
          const text =
            typeof target.data?.text === "string"
              ? target.data.text
              : Array.isArray(target.content)
                ? target.content.map((c) => c.text || "").join("")
                : "Mindmap";
          target.data = {
            root: {
              id: generateId("n"),
              text: text.slice(0, 30) || "ACT",
              children: [],
            },
          };
        } else if (targetType === "paragraph") {
          target.data = { text: "" };
        }
        return { ok: true, block: target, oldType };
      }

      // Mindmap Semantic Operations
      case "mindmap_add_node": {
        const { blockId, parentId, text, style, id: nodeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`mindmap_add_node: block "${blockId}" not found`);
        return mindmap_add_node(target, { parentId, text, style, id: nodeId, expectedVersion });
      }

      case "mindmap_update_node": {
        const { blockId, nodeId, patch } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`mindmap_update_node: block "${blockId}" not found`);
        return mindmap_update_node(target, { nodeId, patch, expectedVersion });
      }

      case "mindmap_delete_node": {
        const { blockId, nodeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`mindmap_delete_node: block "${blockId}" not found`);
        return mindmap_delete_node(target, { nodeId, expectedVersion });
      }

      case "mindmap_move_node": {
        const { blockId, nodeId, newParentId, afterNodeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`mindmap_move_node: block "${blockId}" not found`);
        return mindmap_move_node(target, { nodeId, newParentId, afterNodeId, expectedVersion });
      }

      // Flowchart Semantic Operations
      case "flowchart_add_node": {
        const { blockId, text, kind, id: nodeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`flowchart_add_node: block "${blockId}" not found`);
        return flowchart_add_node(target, { text, kind, id: nodeId, expectedVersion });
      }

      case "flowchart_update_node": {
        const { blockId, nodeId, patch } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`flowchart_update_node: block "${blockId}" not found`);
        return flowchart_update_node(target, { nodeId, patch, expectedVersion });
      }

      case "flowchart_delete_node": {
        const { blockId, nodeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`flowchart_delete_node: block "${blockId}" not found`);
        return flowchart_delete_node(target, { nodeId, expectedVersion });
      }

      case "flowchart_add_edge": {
        const { blockId, from, to, label, id: edgeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`flowchart_add_edge: block "${blockId}" not found`);
        return flowchart_add_edge(target, { from, to, label, id: edgeId, expectedVersion });
      }

      case "flowchart_delete_edge": {
        const { blockId, edgeId } = op;
        const target = findTarget(blockId);
        if (!target) throw new Error(`flowchart_delete_edge: block "${blockId}" not found`);
        return flowchart_delete_edge(target, { edgeId, expectedVersion });
      }

      default:
        throw new Error(`Unsupported operation: ${opName}`);
    }
  }

  // --------------------------------------------------------------------------
  // Section 21: Proposed Transaction & Change Preview
  // --------------------------------------------------------------------------
  proposeTransaction({ actor = "ai", operations = [], description = "" } = {}) {
    if (!Array.isArray(operations) || operations.length === 0) {
      throw new Error("proposeTransaction: operations must be a non-empty array");
    }

    // Dry-run on a simulated copy of blocks
    const simulatedBlocks = deepClone(this.blocks);
    const beforeMap = new Map(this.blocks.map((b) => [b.id, deepClone(b)]));

    // Execute dry run; throws if any validation/version check fails
    for (const op of operations) {
      this._executeOp(simulatedBlocks, op);
    }

    // Calculate diff preview
    const afterMap = new Map(simulatedBlocks.map((b) => [b.id, deepClone(b)]));
    const added = [];
    const updated = [];
    const deleted = [];

    for (const [id, afterBlock] of afterMap.entries()) {
      if (!beforeMap.has(id)) {
        added.push(afterBlock);
      } else {
        const beforeBlock = beforeMap.get(id);
        if (JSON.stringify(beforeBlock) !== JSON.stringify(afterBlock)) {
          updated.push({
            id,
            type: afterBlock.type,
            before: beforeBlock,
            after: afterBlock,
          });
        }
      }
    }

    for (const [id, beforeBlock] of beforeMap.entries()) {
      if (!afterMap.has(id)) {
        deleted.push(beforeBlock);
      }
    }

    const isLargeEdit =
      added.length + updated.length + deleted.length >= 3 ||
      deleted.length >= 2 ||
      operations.some((op) => op.op === "transform_block");

    const transactionId = generateId("tx");

    const staged = {
      transactionId,
      actor,
      description,
      operations: deepClone(operations),
      simulatedBlocks,
      preview: {
        added,
        updated,
        deleted,
        isLargeEdit,
        totalChanges: added.length + updated.length + deleted.length,
      },
      status: "pending",
      commit: () => this.commitTransaction(transactionId),
      reject: () => this.rejectTransaction(transactionId),
    };

    this.stagedTransactions.set(transactionId, staged);
    return staged;
  }

  commitTransaction(transactionId) {
    const staged = this.stagedTransactions.get(transactionId);
    if (!staged) {
      throw new Error(`commitTransaction: staged transaction "${transactionId}" not found`);
    }
    if (staged.status !== "pending") {
      throw new Error(`commitTransaction: transaction is already ${staged.status}`);
    }

    // Save exact snapshot before commit for atomic rollback
    const snapshotBefore = deepClone(this.blocks);

    // Apply the simulated state
    this.blocks = deepClone(staged.simulatedBlocks);
    staged.status = "committed";

    const txRecord = {
      transactionId,
      actor: staged.actor,
      description: staged.description,
      operations: staged.operations,
      timestamp: new Date().toISOString(),
      reversible: true,
      snapshotBefore,
      snapshotAfter: deepClone(this.blocks),
    };

    this.transactionHistory.push(txRecord);
    this.undoStack.push(txRecord);
    this.redoStack = []; // clear redo on new commit
    this.stagedTransactions.delete(transactionId);

    return {
      ok: true,
      transactionId,
      blocks: deepClone(this.blocks),
    };
  }

  rejectTransaction(transactionId) {
    const staged = this.stagedTransactions.get(transactionId);
    if (!staged) {
      throw new Error(`rejectTransaction: staged transaction "${transactionId}" not found`);
    }
    staged.status = "rejected";
    this.stagedTransactions.delete(transactionId);
    return { ok: true, transactionId, rejected: true };
  }

  // --------------------------------------------------------------------------
  // Direct / Immediate Transaction Execution
  // --------------------------------------------------------------------------
  executeTransaction({ actor = "ai", operations = [], description = "", previewMode = false } = {}) {
    if (previewMode) {
      return this.proposeTransaction({ actor, operations, description });
    }

    // Staging and immediate commit
    const staged = this.proposeTransaction({ actor, operations, description });
    return staged.commit();
  }

  // --------------------------------------------------------------------------
  // Section 22: AI Undo Transaction Log & Rollback
  // Human can "Undo AI change" atomically!
  // --------------------------------------------------------------------------
  undoTransaction(transactionId) {
    let txRecord = null;
    let index = -1;

    if (transactionId) {
      index = this.undoStack.findIndex((t) => t.transactionId === transactionId);
      if (index === -1) {
        throw new Error(`undoTransaction: transaction "${transactionId}" not found in undo history`);
      }
      txRecord = this.undoStack[index];
    } else {
      // Find last reversible transaction
      index = this.undoStack.length - 1;
      txRecord = this.undoStack[index];
    }

    if (!txRecord || !txRecord.reversible) {
      throw new Error("undoTransaction: no reversible transaction available to undo");
    }

    // Snapshots cannot selectively undo an older transaction without losing
    // newer changes. Reject before touching document or history.
    if (index !== this.undoStack.length - 1) {
      throw new Error('undoTransaction: only the latest transaction can be undone');
    }

    // Atomic restoration of document snapshot
    const currentSnapshot = deepClone(this.blocks);
    this.blocks = deepClone(txRecord.snapshotBefore);

    // Remove from undo stack and add to redo stack
    this.undoStack.splice(index, 1);
    this.redoStack.push({
      ...txRecord,
      snapshotBefore: currentSnapshot,
      snapshotAfter: deepClone(this.blocks),
    });

    return {
      ok: true,
      undoneTransactionId: txRecord.transactionId,
      actor: txRecord.actor,
      blocks: deepClone(this.blocks),
    };
  }

  undoLastAI() {
    // Find latest transaction with actor === 'ai'
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      if (this.undoStack[i].actor === "ai" && this.undoStack[i].reversible) {
        return this.undoTransaction(this.undoStack[i].transactionId);
      }
    }
    throw new Error("undoLastAI: no AI transaction found to undo");
  }

  canUndoAI() {
    const latest = this.undoStack.at(-1);
    return !!latest && latest.actor === 'ai' && latest.reversible;
  }

  getTransactionHistory() {
    return deepClone(this.transactionHistory);
  }
}

function createAIProtocolEngine(initialBlocks = []) {
  return new AIProtocolEngine(initialBlocks);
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

  // Mindmap Semantic Operations
  mindmap_add_node,
  mindmap_update_node,
  mindmap_delete_node,
  mindmap_move_node,
  findMindmapNode,
  getNodeLayoutOverride,
  setNodeLayoutOverride,
  clearNodeLayoutOverride,
  countMindmapNodes,

  // Flowchart Schemas, Tools & Converters
  flowchart_add_node,
  flowchart_update_node,
  flowchart_delete_node,
  flowchart_add_edge,
  flowchart_delete_edge,
  flowchartToMermaid,
  flowchartToGraphviz,
  flowchartToLayout,

  // Chart Schemas & Converters
  chartToEChartsOption,
  validateChartData,

  // AI Context Extraction
  toAIContext,
  documentToAIContext,

  // Concurrency & Optimistic Versioning
  VersionConflictError,
  checkAndIncrementVersion,

  // Preview, Transactions & Engine
  AIProtocolEngine,
  createAIProtocolEngine,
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
  mindmap_add_node,
  mindmap_update_node,
  mindmap_delete_node,
  mindmap_move_node,
  findMindmapNode,
  getNodeLayoutOverride,
  setNodeLayoutOverride,
  clearNodeLayoutOverride,
  countMindmapNodes,
  flowchart_add_node,
  flowchart_update_node,
  flowchart_delete_node,
  flowchart_add_edge,
  flowchart_delete_edge,
  flowchartToMermaid,
  flowchartToGraphviz,
  flowchartToLayout,
  chartToEChartsOption,
  validateChartData,
  toAIContext,
  documentToAIContext,
  VersionConflictError,
  checkAndIncrementVersion,
  AIProtocolEngine,
  createAIProtocolEngine,
  bnBlockToProto,
  protoBlockToBN,
  applyProtoPatch,
};
