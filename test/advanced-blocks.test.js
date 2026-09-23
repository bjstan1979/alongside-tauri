import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockNoteEditor } from '@blocknote/core';
import {
  alongsideSchema,
  alongsideBlockSpecs,
  ALL_16_BLOCK_TYPES,
  validate16BlockTypes,
  renderMermaidSVG,
  getAlongsideSlashMenuItems,
  mindmapOutlineToFlowchartLR
} from '../src/bn/advanced-blocks.js';

test('1. Schema Validation: 16 content types and a note section container', () => {
  const result = validate16BlockTypes(alongsideSchema);
  assert.equal(result.valid, true, 'All 16 block types must be present');
  assert.equal(result.total, 17, 'Content blocks plus noteSection');
  assert.deepEqual(result.missing, [], 'No block types should be missing');
  assert.deepEqual(result.types, [...ALL_16_BLOCK_TYPES,'noteSection'].sort());
});

test('2. Built-in & Advanced Blocks Creation and Manipulation', () => {
  const editor = BlockNoteEditor.create({ schema: alongsideSchema });
  assert.ok(editor, 'Editor instance created with extended schema');

  // Insert test blocks covering built-in, list, embed, table, diagram, and mindmap
  const blocksToInsert = [
    { type: 'paragraph', content: '测试段落' },
    { type: 'heading', props: { level: 2 }, content: '二级标题' },
    { type: 'quote', content: '引言内容' },
    { type: 'checkListItem', props: { checked: true }, content: '已完成事项' },
    { type: 'toggleListItem', content: '可折叠大纲' },
    { type: 'codeBlock', props: { language: 'javascript' }, content: 'console.log("hello");' },
    { type: 'divider' },
    { type: 'diagram', props: { engine: 'mermaid' }, content: 'graph LR\nA-->B' },
    { type: 'mindmap', props: { title: '思考导图' }, content: '主节点\n  子节点1\n  子节点2' }
  ];

  editor.insertBlocks(blocksToInsert, editor.document[0], 'after');
  
  const insertedTypes = editor.document.map(b => b.type);
  assert.ok(insertedTypes.includes('diagram'), 'Document must contain diagram block');
  assert.ok(insertedTypes.includes('mindmap'), 'Document must contain mindmap block');
  assert.ok(insertedTypes.includes('codeBlock'), 'Document must contain codeBlock');
  assert.ok(insertedTypes.includes('toggleListItem'), 'Document must contain toggleListItem');
  assert.ok(insertedTypes.includes('checkListItem'), 'Document must contain checkListItem');

  // Verify diagram block properties and content
  const diagramBlock = editor.document.find(b => b.type === 'diagram');
  assert.equal(diagramBlock.props.engine, 'mermaid');
  const diagramText = Array.isArray(diagramBlock.content) 
    ? diagramBlock.content.map(c => c.text || '').join('') 
    : diagramBlock.content;
  assert.ok(diagramText.includes('graph LR'), 'Diagram content preserved');

  // Verify mindmap block properties and content
  const mindmapBlock = editor.document.find(b => b.type === 'mindmap');
  assert.equal(mindmapBlock.props.title, '思考导图');
});

test('3. Mermaid SVG Renderer Output Verification', () => {
  const code = 'flowchart TD\nStart --> Stop';
  const svg = renderMermaidSVG(code, 'test-diagram-1');
  assert.ok(typeof svg === 'string', 'renderMermaidSVG must return a string');
  assert.ok(svg.includes('<svg'), 'Output must contain svg tag');
  assert.ok(svg.includes('Mermaid Diagram'), 'Output must identify as Mermaid Diagram');
});

test('4. Slash Menu Extended Items Registration', () => {
  const editor = BlockNoteEditor.create({ schema: alongsideSchema });
  const items = getAlongsideSlashMenuItems(editor);
  
  assert.ok(Array.isArray(items), 'Slash menu items must be an array');
  assert.ok(items.length >= 25, `Expected at least 25 items, got ${items.length}`);

  const itemTitles = items.map(i => i.title);
  assert.ok(itemTitles.includes('Diagram 图表'), 'Slash menu must include Diagram 图表');
  assert.ok(itemTitles.includes('Mindmap 思维导图'), 'Slash menu must include Mindmap 思维导图');
});

test('5. Rich Inline Styles Schema Compatibility', () => {
  const editor = BlockNoteEditor.create({ schema: alongsideSchema });
  
  const richBlock = {
    type: 'paragraph',
    content: [
      { type: 'text', text: '加粗文字', styles: { bold: true } },
      { type: 'text', text: ' 彩色文字', styles: { textColor: 'blue', backgroundColor: 'yellow' } },
      { type: 'link', content: '超链接', href: 'https://alongside.local' }
    ]
  };

  editor.insertBlocks([richBlock], editor.document[0], 'after');
  const found = editor.document.find(b => b.type === 'paragraph' && Array.isArray(b.content) && b.content.length === 3);
  assert.ok(found, 'Rich inline styles block inserted cleanly');
  assert.equal(found.content[0].styles.bold, true);
  assert.equal(found.content[1].styles.textColor, 'blue');
  assert.equal(found.content[2].type, 'link');
});

test('N. mindmapOutlineToFlowchartLR: 剥离形状语法，树形布局不显示 root/括号（2026-09-22 实测反馈）', () => {
  // 常规写法：root((中心))
  const out = mindmapOutlineToFlowchartLR('mindmap\n  root((红楼梦人物关系))\n    荣国府\n      贾母\n        贾宝玉');
  assert.ok(out, '合法大纲应转换成功');
  assert.ok(!out.includes('"root'), 'root 前缀不得进入节点文字: ' + out);
  assert.ok(out.includes('"红楼梦人物关系"'), '中心文字应干净: ' + out);
  assert.ok(out.includes('"荣国府"') && out.includes('"贾母"') && out.includes('"贾宝玉"'), '普通行原样保留');
  assert.ok(out.includes(' --- '), '父子关系使用无箭头连线');
  // 用户删掉 root 后的写法：((中心)) 同样干净
  const out2 = mindmapOutlineToFlowchartLR('mindmap\n  ((红楼梦人物关系))\n    林黛玉');
  assert.ok(out2, '无 id 的形状行也应转换成功');
  assert.ok(!out2.includes('((红楼梦人物关系))'), '括号不进入节点文字: ' + out2);
  assert.ok(out2.includes('"红楼梦人物关系"'), '中心文字干净: ' + out2);
  // 形状语法对照：方角/六角/圆角
  const out3 = mindmapOutlineToFlowchartLR('mindmap\n  主题\n    root[方角]\n    hex{六角}\n    圆(圆角)');
  assert.ok(out3.includes('"方角"') && out3.includes('"六角"') && out3.includes('"圆角"'), '各类形状行取内文字: ' + out3);
  // 普通文字含括号的行为与 mermaid 自身解析一致（首 token 为 id）
  const out4 = mindmapOutlineToFlowchartLR('mindmap\n  娶(贾敏)');
  assert.ok(out4.includes('"贾敏"'), out4);
});
