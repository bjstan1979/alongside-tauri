import test from "node:test";
import assert from "node:assert/strict";
import {
  registerBlock, getBlockDefinition, hasBlock, unregisterBlock,
  getAllBlockTypes, getAIBlockTypes, resetRegistry,
  toAIContext, documentToAIContext,
  VersionConflictError, checkAndIncrementVersion,
} from "../../src/bn/ai-protocol.js";

test("1. Component Registry", async (t) => {
  await t.test("Built-in blocks are registered by default", () => {
    resetRegistry();
    const types = getAllBlockTypes();
    for (const type of ["paragraph", "heading", "quote", "callout", "todo", "table", "image", "divider"]) {
      assert.equal(hasBlock(type), true, `expected ${type} registered`);
      assert.ok(types.includes(type));
    }
  });
  await t.test("New block type can be registered and queried dynamically", () => {
    resetRegistry();
    registerBlock({
      type: "kanban", schema: { columns: [] },
      ai: { readable: true, creatable: true, editable: false },
      toAIContext: (b) => ({ id: b.id, type: "kanban", summary: "看板" }),
    });
    assert.equal(hasBlock("kanban"), true);
    assert.equal(getBlockDefinition("kanban").ai.editable, false);
    assert.ok(getAIBlockTypes({ readable: true }).includes("kanban"));
    assert.ok(!getAIBlockTypes({ editable: true }).includes("kanban"));
    unregisterBlock("kanban");
    assert.equal(hasBlock("kanban"), false);
  });
});

test("2. AI Context Extraction & Pruning", async (t) => {
  await t.test("toAIContext prunes layout and DOM noise on core blocks", () => {
    const block = { id: "p1", type: "paragraph", version: 2, content: [{ type: "text", text: "Hello Alongside" }], runtimeState: { viewport: { x: 100 } } };
    const ctx = toAIContext(block);
    assert.equal(ctx.id, "p1");
    assert.equal(ctx.type, "paragraph");
    assert.equal(ctx.version, 2);
    assert.equal(ctx.runtimeState, undefined);
  });
  await t.test("documentToAIContext handles mixed core block types cleanly", () => {
    const doc = [
      { id: "h1", type: "heading", props: { level: 1 }, content: [{ text: "Title" }] },
      { id: "p1", type: "paragraph", content: [{ text: "Body" }] },
      { id: "d1", type: "divider" },
    ];
    const ctx = documentToAIContext(doc);
    assert.equal(ctx.length, 3);
    assert.equal(ctx[0].type, "heading");
    assert.equal(ctx[2].type, "divider");
  });
});

test("3. Concurrency & Optimistic Versioning", async (t) => {
  await t.test("Mutations with matching expectedVersion succeed and increment version", () => {
    const b = { id: "b1", version: 3 };
    checkAndIncrementVersion(b, 3);
    assert.equal(b.version, 4);
  });
  await t.test("Mutations with mismatched expectedVersion reject with version_conflict", () => {
    const b = { id: "b1", version: 3 };
    assert.throws(() => checkAndIncrementVersion(b, 2), (e) => e instanceof VersionConflictError && e.code === "version_conflict");
  });
});
