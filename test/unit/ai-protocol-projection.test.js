/**
 * 协议块投影单元测试（BN block ↔ {id, type, data}）
 * 这些纯函数被 island 的协议工具面（get_blocks/insert_block/update_block/transform_block）使用。
 */
const assert = require("node:assert");
const test = require("node:test");
const {
  bnBlockToProto,
  protoBlockToBN,
  applyProtoPatch,
} = require("../../src/bn/ai-protocol.js");

test("bnBlockToProto：heading 投影 text+level", () => {
  const bn = { id: "h1", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "标题" }] };
  const p = bnBlockToProto(bn);
  assert.deepEqual(p, { id: "h1", type: "heading", data: { text: "标题", level: 2 } });
});

test("bnBlockToProto：checkListItem 投影 checked 布尔化", () => {
  const bn = { id: "c1", type: "checkListItem", props: { checked: "true" }, content: [{ type: "text", text: "任务" }] };
  const p = bnBlockToProto(bn);
  assert.equal(p.data.checked, true);
  assert.equal(p.data.text, "任务");
});

test("bnBlockToProto：diagram 投影 engine+source", () => {
  const bn = { id: "d1", type: "diagram", props: { engine: "mermaid" }, content: [{ type: "text", text: "graph TD\nA-->B" }] };
  const p = bnBlockToProto(bn);
  assert.deepEqual(p.data, { engine: "mermaid", source: "graph TD\nA-->B" });
});

test("bnBlockToProto：table 投影为字符串二维数组", () => {
  const bn = {
    id: "t1", type: "table",
    content: { rows: [
      { cells: [{ content: [{ type: "text", text: "甲" }] }, { content: [{ type: "text", text: "乙" }] }] },
      { cells: [{ content: [{ type: "text", text: "1" }] }, { content: [] }] },
    ] },
  };
  const p = bnBlockToProto(bn);
  assert.deepEqual(p.data.rows, [["甲", "乙"], ["1", ""]]);
});

test("bnBlockToProto：嵌套 children 递归投影", () => {
  const bn = { id: "b1", type: "bulletListItem", content: [{ type: "text", text: "父" }], children: [
    { id: "b2", type: "bulletListItem", content: [{ type: "text", text: "子" }] },
  ] };
  const p = bnBlockToProto(bn);
  assert.equal(p.children.length, 1);
  assert.equal(p.children[0].data.text, "子");
});

test("bnBlockToProto：includeData=false 只回 id/type", () => {
  const p = bnBlockToProto({ id: "x", type: "paragraph", content: [{ type: "text", text: "长文本" }] }, false);
  assert.deepEqual(p, { id: "x", type: "paragraph" });
});

test("protoBlockToBN：协议块 → BN（含 keepId 身份保持）", () => {
  const bn = protoBlockToBN({ type: "checkListItem", data: { text: "新任务", checked: true } }, "keep-1");
  assert.equal(bn.id, "keep-1");
  assert.equal(bn.type, "checkListItem");
  assert.equal(bn.props.checked, true);
  assert.equal(bn.content, "新任务");
});

test("protoBlockToBN：未知类型降级为段落保文本", () => {
  const bn = protoBlockToBN({ type: "kanban", data: { text: "卡片" } });
  assert.equal(bn.type, "paragraph");
  assert.equal(bn.content, "卡片");
});

test("applyProtoPatch：data 深路径 + props 路径 + 顶层", () => {
  const proto = { id: "a", type: "heading", data: { text: "旧", level: 1 }, props: {} };
  applyProtoPatch(proto, {
    "data.text": "新",
    "data.level": 3,
    "props.extra": "x",
    custom: 1,
  });
  assert.equal(proto.data.text, "新");
  assert.equal(proto.data.level, 3);
  assert.equal(proto.props.extra, "x");
  assert.equal(proto.custom, 1);
});

test("往返：BN → 协议 → BN 内容等价", () => {
  const bn = { id: "r1", type: "diagram", props: { engine: "mermaid" }, content: [{ type: "text", text: "flowchart LR\nA-->B" }] };
  const back = protoBlockToBN(bnBlockToProto(bn), "r1");
  assert.equal(back.type, "diagram");
  assert.equal(back.props.engine, "mermaid");
  assert.equal(back.content, "flowchart LR\nA-->B");
});

test("往返：table 不再降级为空段落（update_block 数据丢失修复）", () => {
  const bn = {
    id: "t1", type: "table",
    content: { rows: [
      { cells: [{ content: [{ type: "text", text: "列A" }] }, { content: [{ type: "text", text: "列B" }] }] },
      { cells: [{ content: [{ type: "text", text: "1" }] }, { content: [] }] },
    ] },
  };
  const back = protoBlockToBN(bnBlockToProto(bn), "t1");
  assert.equal(back.type, "table");
  assert.equal(back.id, "t1");
  assert.equal(back.content.type, "tableContent");
  assert.equal(back.content.rows.length, 2);
  assert.equal(back.content.rows[0].type, "tableRow");
  assert.equal(back.content.rows[0].cells[0].type, "tableCell");
  assert.equal(back.content.rows[0].cells[0].content[0].text, "列A");
  assert.equal(back.content.rows[1].cells[1].content.length, 0);
});

test("protoBlockToBN：divider 分支保留分割线", () => {
  assert.deepEqual(protoBlockToBN({ type: "divider", data: {} }), { type: "divider" });
});

test("protoBlockToBN：table 容错非法 rows 不抛错", () => {
  const back = protoBlockToBN({ type: "table", data: { rows: "不是数组" } });
  assert.equal(back.type, "table");
  assert.equal(back.content.rows.length, 0);
});
