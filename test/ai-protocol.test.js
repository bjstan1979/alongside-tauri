/**
 * Test Suite for Alongside AI Block Protocol
 * Validates:
 * 1. Mindmap Semantic Operations (Sections 10, 11, 12) & Human Layout Invariant
 * 2. Flowchart & Chart Schemas & Runtime Converters (Sections 16, 17)
 * 3. Component Registry (Section 18)
 * 4. AI Context Extraction & Pruning (Section 19)
 * 5. Concurrency & Optimistic Versioning (Section 20)
 * 6. Change Preview & AI Undo Transaction (Sections 21, 22)
 */

const assert = require("node:assert");
const test = require("node:test");

const {
  // Registry
  registerBlock,
  getBlockDefinition,
  hasBlock,
  unregisterBlock,
  getAllBlockTypes,
  getAIBlockTypes,
  resetRegistry,

  // Mindmap
  mindmap_add_node,
  mindmap_update_node,
  mindmap_delete_node,
  mindmap_move_node,
  findMindmapNode,
  setNodeLayoutOverride,
  getNodeLayoutOverride,
  clearNodeLayoutOverride,

  // Flowchart
  flowchart_add_node,
  flowchart_update_node,
  flowchart_delete_node,
  flowchart_add_edge,
  flowchart_delete_edge,
  flowchartToMermaid,
  flowchartToGraphviz,
  flowchartToLayout,

  // Chart
  chartToEChartsOption,
  validateChartData,

  // AI Context
  toAIContext,
  documentToAIContext,

  // Concurrency & Versioning
  VersionConflictError,
  checkAndIncrementVersion,

  // Preview, Transactions & Engine
  AIProtocolEngine,
  createAIProtocolEngine,
} = require("../src/bn/ai-protocol.js");

// ============================================================================
// 1. Mindmap Semantic Operations & Layout Invariant (Sections 10, 11, 12)
// ============================================================================
test("1. Mindmap: Semantic Operations & Manual Layout Invariant", async (t) => {
  await t.test("mindmap_add_node adds child node to root and deep nodes", () => {
    const block = {
      id: "mm_1",
      type: "mindmap",
      version: 1,
      data: {
        root: {
          id: "root_1",
          text: "ACT实践",
          children: [
            { id: "c1", text: "接纳", children: [] },
          ],
        },
      },
    };

    // Add child to root
    const res1 = mindmap_add_node(block, {
      parentId: "root_1",
      text: "认知解离",
      id: "c2",
      style: { emphasis: "strong", colorRole: "accent" },
    });
    assert.strictEqual(res1.ok, true);
    assert.strictEqual(res1.node.id, "c2");
    assert.strictEqual(res1.node.text, "认知解离");
    assert.strictEqual(res1.node.style.emphasis, "strong");
    assert.strictEqual(block.data.root.children.length, 2);

    // Add deep child under c1
    const res2 = mindmap_add_node(block, {
      parentId: "c1",
      text: "允许痛苦存在",
      id: "c1_1",
    });
    assert.strictEqual(res2.ok, true);
    assert.strictEqual(block.data.root.children[0].children.length, 1);
    assert.strictEqual(block.data.root.children[0].children[0].text, "允许痛苦存在");
  });

  await t.test("mindmap_update_node updates text and style without touching other nodes", () => {
    const block = {
      id: "mm_2",
      type: "mindmap",
      data: {
        root: {
          id: "r",
          text: "Root",
          children: [
            { id: "n1", text: "Original", style: { colorRole: "blue" } },
          ],
        },
      },
    };

    const res = mindmap_update_node(block, {
      nodeId: "n1",
      patch: { text: "Updated Text", style: { emphasis: "strong" } },
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.node.text, "Updated Text");
    assert.strictEqual(res.node.style.colorRole, "blue");
    assert.strictEqual(res.node.style.emphasis, "strong");
  });

  await t.test("mindmap_delete_node removes target node and preserves siblings", () => {
    const block = {
      id: "mm_3",
      type: "mindmap",
      data: {
        root: {
          id: "r",
          text: "Root",
          children: [
            { id: "n1", text: "Node 1" },
            { id: "n2", text: "Node 2" },
            { id: "n3", text: "Node 3" },
          ],
        },
      },
      runtimeState: {
        layoutOverrides: {
          n1: { x: 10, y: 20 },
          n2: { x: 50, y: 60 },
          n3: { x: 100, y: 120 },
        },
      },
    };

    // Delete n2
    const res = mindmap_delete_node(block, { nodeId: "n2" });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.deletedNode.id, "n2");
    assert.strictEqual(block.data.root.children.length, 2);
    assert.deepStrictEqual(
      block.data.root.children.map((c) => c.id),
      ["n1", "n3"]
    );

    // Invariant: sibling layout overrides remain intact
    assert.deepStrictEqual(getNodeLayoutOverride(block, "n1"), { x: 10, y: 20 });
    assert.deepStrictEqual(getNodeLayoutOverride(block, "n3"), { x: 100, y: 120 });
    assert.strictEqual(getNodeLayoutOverride(block, "n2"), null);

    // Cannot delete root node
    assert.throws(() => {
      mindmap_delete_node(block, { nodeId: "r" });
    }, /cannot delete root node/i);
  });

  await t.test("mindmap_move_node relocates node with ordering and cycle detection", () => {
    const block = {
      id: "mm_4",
      type: "mindmap",
      data: {
        root: {
          id: "r",
          text: "Root",
          children: [
            {
              id: "branchA",
              text: "Branch A",
              children: [
                { id: "leafA1", text: "Leaf A1" },
                { id: "leafA2", text: "Leaf A2" },
              ],
            },
            {
              id: "branchB",
              text: "Branch B",
              children: [
                { id: "leafB1", text: "Leaf B1" },
              ],
            },
          ],
        },
      },
    };

    // Move leafA1 to branchB after leafB1
    const res1 = mindmap_move_node(block, {
      nodeId: "leafA1",
      newParentId: "branchB",
      afterNodeId: "leafB1",
    });
    assert.strictEqual(res1.ok, true);
    assert.strictEqual(block.data.root.children[0].children.length, 1);
    assert.strictEqual(block.data.root.children[1].children.length, 2);
    assert.strictEqual(block.data.root.children[1].children[1].id, "leafA1");

    // Edge case: cycle detection (moving branchA into its own descendant leafA2)
    assert.throws(() => {
      mindmap_move_node(block, {
        nodeId: "branchA",
        newParentId: "leafA2",
      });
    }, /Cycle detected/i);
  });

  await t.test("Layout Invariant: Agent semantic mutation preserves human drag offsets", () => {
    const block = {
      id: "mm_5",
      type: "mindmap",
      data: {
        root: {
          id: "r",
          text: "ACT实践",
          children: [
            { id: "n1", text: "接纳" },
            { id: "n2", text: "价值" },
          ],
        },
      },
      runtimeState: {
        layoutOverrides: {
          n1: { x: 150, y: -80 },
          n2: { x: 300, y: 120 },
        },
        viewport: { x: 0, y: 0, zoom: 1.2 },
      },
    };

    // User dragged n1 and n2 manually
    assert.deepStrictEqual(getNodeLayoutOverride(block, "n1"), { x: 150, y: -80 });
    assert.deepStrictEqual(getNodeLayoutOverride(block, "n2"), { x: 300, y: 120 });

    // Agent adds a new node "承诺行动"
    mindmap_add_node(block, { parentId: "r", text: "承诺行动", id: "n3" });

    // Agent updates "价值" to "明确个人价值"
    mindmap_update_node(block, { nodeId: "n2", patch: { text: "明确个人价值" } });

    // Human manual coordinates MUST NOT be lost or altered
    assert.deepStrictEqual(getNodeLayoutOverride(block, "n1"), { x: 150, y: -80 });
    assert.deepStrictEqual(getNodeLayoutOverride(block, "n2"), { x: 300, y: 120 });
    assert.strictEqual(block.runtimeState.viewport.zoom, 1.2);
  });
});

// ============================================================================
// 2. Flowchart & Chart Schemas & Runtime Converters (Sections 16, 17)
// ============================================================================
test("2. Flowchart & Chart Schemas & Runtime Converters", async (t) => {
  await t.test("Flowchart semantic operations: add, update, delete, edge connection", () => {
    const flowchartBlock = {
      id: "fc_1",
      type: "flowchart",
      data: {
        nodes: [
          { id: "start", text: "开始", kind: "start" },
          { id: "step1", text: "收集数据", kind: "process" },
        ],
        edges: [
          { id: "e1", from: "start", to: "step1" },
        ],
      },
    };

    // Add decision node
    flowchart_add_node(flowchartBlock, { id: "cond", text: "数据完整？", kind: "decision" });
    assert.strictEqual(flowchartBlock.data.nodes.length, 3);

    // Add edges
    flowchart_add_edge(flowchartBlock, { id: "e2", from: "step1", to: "cond" });
    flowchart_add_node(flowchartBlock, { id: "end", text: "结束", kind: "end" });
    flowchart_add_edge(flowchartBlock, { id: "e3", from: "cond", to: "end", label: "是" });
    assert.strictEqual(flowchartBlock.data.edges.length, 3);

    // Delete step1 node -> e1 and e2 should be cascade deleted
    flowchart_delete_node(flowchartBlock, { nodeId: "step1" });
    assert.strictEqual(flowchartBlock.data.nodes.some((n) => n.id === "step1"), false);
    assert.strictEqual(flowchartBlock.data.edges.some((e) => e.from === "step1" || e.to === "step1"), false);
    assert.strictEqual(flowchartBlock.data.edges.length, 1);
  });

  await t.test("flowchartToMermaid converter produces valid Mermaid syntax", () => {
    const data = {
      nodes: [
        { id: "s", text: "开始", kind: "start" },
        { id: "p", text: "执行任务", kind: "process" },
        { id: "d", text: "是否合格？", kind: "decision" },
        { id: "e", text: "结束", kind: "end" },
      ],
      edges: [
        { id: "e1", from: "s", to: "p" },
        { id: "e2", from: "p", to: "d" },
        { id: "e3", from: "d", to: "e", label: "合格" },
      ],
    };

    const mermaid = flowchartToMermaid(data);
    assert.ok(mermaid.includes("flowchart TD"));
    assert.ok(mermaid.includes('s(["开始"])'));
    assert.ok(mermaid.includes('p["执行任务"]'));
    assert.ok(mermaid.includes('d{"是否合格？"}'));
    assert.ok(mermaid.includes("s --> p"));
    assert.ok(mermaid.includes("d -->|合格| e"));
  });

  await t.test("flowchartToGraphviz converter produces valid DOT syntax", () => {
    const data = {
      nodes: [
        { id: "start", text: "开始", kind: "start" },
        { id: "step", text: "步骤", kind: "process" },
      ],
      edges: [{ id: "e1", from: "start", to: "step", label: "进入" }],
    };

    const dot = flowchartToGraphviz(data);
    assert.ok(dot.includes("digraph Flowchart {"));
    assert.ok(dot.includes('"start" [label="开始", shape=ellipse];'));
    assert.ok(dot.includes('"step" [label="步骤", shape=box];'));
    assert.ok(dot.includes('"start" -> "step" [label="进入"];'));
  });

  await t.test("flowchartToLayout preserves manual layoutOverrides while computing auto coords", () => {
    const data = {
      nodes: [
        { id: "n1", text: "A", kind: "start" },
        { id: "n2", text: "B", kind: "process" },
        { id: "n3", text: "C", kind: "end" },
      ],
      edges: [
        { id: "e1", from: "n1", to: "n2" },
        { id: "e2", from: "n2", to: "n3" },
      ],
    };
    const layoutOverrides = {
      n2: { x: 450, y: 320 },
    };

    const layout = flowchartToLayout(data, layoutOverrides);
    assert.strictEqual(layout.nodes.length, 3);
    const n2 = layout.nodes.find((n) => n.id === "n2");
    assert.strictEqual(n2.isManualLayout, true);
    assert.deepStrictEqual(n2.position, { x: 450, y: 320 });

    const n1 = layout.nodes.find((n) => n.id === "n1");
    assert.strictEqual(n1.isManualLayout, false);
    assert.ok(typeof n1.position.x === "number");
    assert.ok(typeof n1.position.y === "number");
  });

  await t.test("chartToEChartsOption converts semantic chart data to ECharts options", () => {
    // Bar chart
    const barData = {
      type: "bar",
      title: "咨询人数",
      x: ["一月", "二月", "三月"],
      series: [
        { name: "门诊", values: [10, 20, 30] },
      ],
    };
    const barOpt = chartToEChartsOption(barData);
    assert.strictEqual(barOpt.title.text, "咨询人数");
    assert.strictEqual(barOpt.xAxis.type, "category");
    assert.deepStrictEqual(barOpt.xAxis.data, ["一月", "二月", "三月"]);
    assert.strictEqual(barOpt.series[0].type, "bar");
    assert.deepStrictEqual(barOpt.series[0].data, [10, 20, 30]);

    // Pie chart
    const pieData = {
      type: "pie",
      title: "经费占比",
      x: ["研发", "市场", "运营"],
      series: [
        { values: [60, 25, 15] },
      ],
    };
    const pieOpt = chartToEChartsOption(pieData);
    assert.strictEqual(pieOpt.series[0].type, "pie");
    assert.deepStrictEqual(pieOpt.series[0].data, [
      { name: "研发", value: 60 },
      { name: "市场", value: 25 },
      { name: "运营", value: 15 },
    ]);

    // Invalid chart type rejected
    assert.throws(() => {
      chartToEChartsOption({ type: "3d-globe", series: [{ values: [1] }] });
    }, /Chart type must be one of/i);
  });
});

// ============================================================================
// 3. Component Registry (Section 18)
// ============================================================================
test("3. Component Registry", async (t) => {
  await t.test("Built-in blocks are registered by default", () => {
    resetRegistry();
    assert.strictEqual(hasBlock("paragraph"), true);
    assert.strictEqual(hasBlock("heading"), true);
    assert.strictEqual(hasBlock("mindmap"), true);
    assert.strictEqual(hasBlock("flowchart"), true);
    assert.strictEqual(hasBlock("chart"), true);
    assert.strictEqual(hasBlock("todo"), true);
    assert.strictEqual(hasBlock("table"), true);
  });

  await t.test("New block type can be registered and queried dynamically", () => {
    registerBlock({
      type: "kanban",
      schema: { columns: [] },
      ai: { readable: true, creatable: true, editable: false },
      toAIContext: (b) => ({
        id: b.id,
        type: "kanban",
        summary: `看板：${b.data?.columns?.length || 0} 个泳道`,
      }),
    });

    assert.strictEqual(hasBlock("kanban"), true);
    const def = getBlockDefinition("kanban");
    assert.strictEqual(def.ai.editable, false);
    assert.strictEqual(def.ai.creatable, true);

    const creatableBlocks = getAIBlockTypes({ creatable: true });
    assert.ok(creatableBlocks.includes("kanban"));

    const editableBlocks = getAIBlockTypes({ editable: false });
    assert.ok(editableBlocks.includes("kanban"));

    // Cleanup
    unregisterBlock("kanban");
    assert.strictEqual(hasBlock("kanban"), false);
  });
});

// ============================================================================
// 4. AI Context Extraction (Section 19)
// ============================================================================
test("4. AI Context Extraction & Pruning", async (t) => {
  await t.test("toAIContext prunes layout coordinates, viewport, and CSS noise", () => {
    const dirtyMindmap = {
      id: "mm_100",
      type: "mindmap",
      version: 4,
      data: {
        root: {
          id: "n1",
          text: "ACT心理灵活性模型",
          children: [
            { id: "n2", text: "接纳", children: [] },
            { id: "n3", text: "认知解离", children: [] },
            { id: "n4", text: "当下", children: [] },
          ],
        },
      },
      runtimeState: {
        layoutOverrides: { n2: { x: 100, y: 200 } },
        viewport: { x: -40, y: 120, zoom: 0.8 },
        selectedNodeId: "n2",
        canvasRef: "[DOM HTMLCanvasElement]",
      },
      style: {
        padding: "16px",
        background: "#ffffff",
      },
    };

    const ctx = toAIContext(dirtyMindmap);

    // Clean summary & semantic content preserved
    assert.strictEqual(ctx.id, "mm_100");
    assert.strictEqual(ctx.type, "mindmap");
    assert.strictEqual(ctx.version, 4);
    assert.strictEqual(ctx.summary, "ACT心理灵活性模型，共 4 个节点");
    assert.strictEqual(ctx.content.root.text, "ACT心理灵活性模型");
    assert.strictEqual(ctx.content.root.children.length, 3);

    // Noise stripped completely
    assert.strictEqual(ctx.runtimeState, undefined);
    assert.strictEqual(ctx.layoutOverrides, undefined);
    assert.strictEqual(ctx.viewport, undefined);
    assert.strictEqual(ctx.style, undefined);
    assert.strictEqual(ctx.canvasRef, undefined);
  });

  await t.test("documentToAIContext handles mixed block types cleanly", () => {
    const doc = [
      { id: "p1", type: "paragraph", version: 1, data: { text: "段落说明" } },
      { id: "h1", type: "heading", version: 1, data: { text: "核心主题", level: 2 } },
      {
        id: "t1",
        type: "todo",
        version: 1,
        data: {
          items: [
            { id: "td1", text: "任务一", checked: true },
            { id: "td2", text: "任务二", checked: false },
          ],
        },
      },
      {
        id: "fc1",
        type: "flowchart",
        version: 1,
        data: {
          nodes: [{ id: "a", text: "A" }, { id: "b", text: "B" }],
          edges: [{ id: "e1", from: "a", to: "b" }],
        },
        runtimeState: { zoom: 1.5 },
      },
    ];

    const aiDoc = documentToAIContext(doc);
    assert.strictEqual(aiDoc.length, 4);
    assert.strictEqual(aiDoc[0].content.text, "段落说明");
    assert.strictEqual(aiDoc[1].content.level, 2);
    assert.strictEqual(aiDoc[2].summary, "待办清单：1/2 已完成");
    assert.strictEqual(aiDoc[3].summary, "流程图：2 个节点，1 条连线");
    assert.strictEqual(aiDoc[3].runtimeState, undefined);
  });
});

// ============================================================================
// 5. Concurrency & Optimistic Versioning (Section 20)
// ============================================================================
test("5. Concurrency & Optimistic Versioning", async (t) => {
  await t.test("Mutations with matching expectedVersion succeed and increment version", () => {
    const block = { id: "b1", type: "paragraph", version: 12, data: { text: "Hello" } };

    const newVersion = checkAndIncrementVersion(block, 12);
    assert.strictEqual(newVersion, 13);
    assert.strictEqual(block.version, 13);
  });

  await t.test("Mutations with mismatched expectedVersion reject with version_conflict", () => {
    const block = { id: "b1", type: "paragraph", version: 13, data: { text: "Hello" } };

    // Agent attempts modification with stale expectedVersion 12
    assert.throws(
      () => {
        checkAndIncrementVersion(block, 12);
      },
      (err) => {
        assert.ok(err instanceof VersionConflictError);
        assert.strictEqual(err.error, "version_conflict");
        assert.strictEqual(err.blockId, "b1");
        assert.strictEqual(err.expectedVersion, 12);
        assert.strictEqual(err.currentVersion, 13);
        return true;
      }
    );
  });

  await t.test("AIProtocolEngine rejects operations with version_conflict", () => {
    const engine = createAIProtocolEngine([
      { id: "b1", type: "paragraph", version: 5, data: { text: "Old Text" } },
    ]);

    // Update with wrong expectedVersion should throw
    assert.throws(() => {
      engine.executeTransaction({
        actor: "ai",
        operations: [
          {
            op: "update_block",
            id: "b1",
            expectedVersion: 4,
            patch: { "data.text": "New Text" },
          },
        ],
      });
    }, /Version conflict on block "b1"/i);

    // Document remains uncorrupted
    assert.strictEqual(engine.getBlock("b1").data.text, "Old Text");
    assert.strictEqual(engine.getBlock("b1").version, 5);

    // Update with correct expectedVersion succeeds
    engine.executeTransaction({
      actor: "ai",
      operations: [
        {
          op: "update_block",
          id: "b1",
          expectedVersion: 5,
          patch: { "data.text": "New Text" },
        },
      ],
    });
    assert.strictEqual(engine.getBlock("b1").data.text, "New Text");
    assert.strictEqual(engine.getBlock("b1").version, 6);
  });
});

// ============================================================================
// 6. Change Preview & AI Undo Transaction (Sections 21, 22)
// ============================================================================
test("6. Change Preview & AI Undo Transaction", async (t) => {
  await t.test("proposeTransaction stages large changes and generates diff preview", () => {
    const engine = createAIProtocolEngine([
      { id: "p1", type: "paragraph", version: 1, data: { text: "P1" } },
      { id: "p2", type: "paragraph", version: 1, data: { text: "P2" } },
      { id: "p3", type: "paragraph", version: 1, data: { text: "P3" } },
    ]);

    // Propose major restructuring
    const staged = engine.proposeTransaction({
      actor: "ai",
      description: "重构为待办与思维导图",
      operations: [
        { op: "delete_block", id: "p3" },
        { op: "update_block", id: "p1", patch: { "data.text": "新标题" } },
        {
          op: "insert_block",
          position: { after: "p1" },
          block: { id: "td1", type: "todo", data: { items: [] } },
        },
      ],
    });

    assert.strictEqual(staged.status, "pending");
    assert.strictEqual(staged.preview.added.length, 1);
    assert.strictEqual(staged.preview.updated.length, 1);
    assert.strictEqual(staged.preview.deleted.length, 1);
    assert.strictEqual(staged.preview.isLargeEdit, true);

    // Live document is NOT changed yet!
    assert.strictEqual(engine.getBlocks().length, 3);
    assert.strictEqual(engine.getBlock("p1").data.text, "P1");

    // Human Rejection test
    staged.reject();
    assert.strictEqual(engine.getBlocks().length, 3);
  });

  await t.test("Staged transaction commit applies changes and records transaction log", () => {
    const engine = createAIProtocolEngine([
      { id: "b1", type: "paragraph", version: 1, data: { text: "Init" } },
    ]);

    const staged = engine.proposeTransaction({
      actor: "ai",
      description: "更新段落内容",
      operations: [
        { op: "update_block", id: "b1", patch: { "data.text": "Committed text" } },
      ],
    });

    staged.commit();
    assert.strictEqual(engine.getBlock("b1").data.text, "Committed text");
    assert.strictEqual(engine.getBlock("b1").version, 2);

    const history = engine.getTransactionHistory();
    assert.strictEqual(history.length, 1);
    assert.strictEqual(history[0].actor, "ai");
    assert.strictEqual(history[0].reversible, true);
  });

  await t.test("Undo AI Change atomically rolls back AI modifications and versions", () => {
    const engine = createAIProtocolEngine([
      { id: "b1", type: "paragraph", version: 1, data: { text: "Original" } },
      { id: "b2", type: "paragraph", version: 1, data: { text: "Second" } },
    ]);

    // AI executes transaction
    engine.executeTransaction({
      actor: "ai",
      description: "AI 重构第 1 段并插入导图",
      operations: [
        { op: "update_block", id: "b1", patch: { "data.text": "AI Modified" } },
        {
          op: "insert_block",
          position: { after: "b1" },
          block: {
            id: "mm_ai",
            type: "mindmap",
            data: { root: { id: "r1", text: "AI Mindmap", children: [] } },
          },
        },
      ],
    });

    assert.strictEqual(engine.getBlock("b1").data.text, "AI Modified");
    assert.strictEqual(engine.getBlocks().length, 3);
    assert.strictEqual(engine.canUndoAI(), true);

    // Human clicks "Undo AI change"
    const undoRes = engine.undoLastAI();
    assert.strictEqual(undoRes.ok, true);
    assert.strictEqual(undoRes.actor, "ai");

    // Exact state and block versions restored!
    assert.strictEqual(engine.getBlocks().length, 2);
    assert.strictEqual(engine.getBlock("b1").data.text, "Original");
    assert.strictEqual(engine.getBlock("b1").version, 1);
    assert.strictEqual(engine.getBlock("mm_ai"), null);
  });
});

// ============================================================================
// 7. Edge Cases & Integration (The Core Principle)
// ============================================================================
test("7. High-Risk Edge Cases & Invariant Protection", async (t) => {
  await t.test("Deep hierarchy cycle prevention across 4 levels (A -> B -> C -> D)", () => {
    const block = {
      id: "mm_deep",
      type: "mindmap",
      data: {
        root: {
          id: "nodeA",
          text: "A",
          children: [
            {
              id: "nodeB",
              text: "B",
              children: [
                {
                  id: "nodeC",
                  text: "C",
                  children: [
                    { id: "nodeD", text: "D", children: [] },
                  ],
                },
              ],
            },
          ],
        },
      },
    };

    // Moving nodeB under nodeD must be blocked
    assert.throws(() => {
      mindmap_move_node(block, { nodeId: "nodeB", newParentId: "nodeD" });
    }, /Cycle detected/i);

    // Moving root must be blocked
    assert.throws(() => {
      mindmap_move_node(block, { nodeId: "nodeA", newParentId: "nodeC" });
    }, /cannot move root node/i);
  });

  await t.test("Transaction failure during proposed dry-run does not corrupt staging or live doc", () => {
    const engine = createAIProtocolEngine([
      { id: "b1", type: "paragraph", version: 10, data: { text: "Doc text" } },
    ]);

    // An invalid operation inside batch (e.g. non-existent target id)
    assert.throws(() => {
      engine.proposeTransaction({
        actor: "ai",
        operations: [
          { op: "update_block", id: "b1", patch: { "data.text": "Valid part" } },
          { op: "update_block", id: "non_existent", patch: { "data.text": "Fails here" } },
        ],
      });
    }, /target block "non_existent" not found/i);

    // Live doc is completely untouched
    assert.strictEqual(engine.getBlock("b1").data.text, "Doc text");
    assert.strictEqual(engine.getBlock("b1").version, 10);
    assert.strictEqual(engine.stagedTransactions.size, 0);
  });
});

/* ======================= 2026-09 审核修复回归 ======================= */

test("flowchartToLayout：有环流程图不死循环（首达分层修复）", () => {
  const data = {
    nodes: [
      { id: "a", text: "A" },
      { id: "b", text: "B" },
      { id: "c", text: "C" },
    ],
    edges: [
      { id: "e1", from: "a", to: "b" },
      { id: "e2", from: "b", to: "a" },   // 成环
      { id: "e3", from: "a", to: "c" },
    ],
  };
  // 修复前：环上节点互相抬层，队列永不排空，本测试会挂死超时
  const layout = flowchartToLayout(data);
  assert.equal(layout.nodes.length, 3);
  assert.equal(layout.nodes.find(n => n.id === "c").position.y, 50 + 120);   // c 在 a 的下一层
});

test("flowchartToLayout：纯环（无入度 0 节点）也能终止", () => {
  const data = {
    nodes: [{ id: "x", text: "X" }, { id: "y", text: "Y" }],
    edges: [{ id: "e1", from: "x", to: "y" }, { id: "e2", from: "y", to: "x" }],
  };
  const layout = flowchartToLayout(data);
  assert.equal(layout.nodes.length, 2);
});
