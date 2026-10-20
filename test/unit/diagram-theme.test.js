import test from 'node:test';
import assert from 'node:assert/strict';
import { diagramTone, mermaidThemeConfig, mindmapNodePaint } from '../../src/bn/diagram-theme.js';
import { mindmapOutlineToFlowchartLR } from '../../src/bn/advanced-blocks.js';

test('diagram theme follows explicit choice before system preference', () => {
  for (const t of ['paper', 'stone', 'sepia', 'bamboo']) assert.equal(diagramTone(t, true), 'light');
  assert.equal(diagramTone('night', false), 'dark');
  assert.equal(diagramTone(undefined, true), 'dark');
  assert.equal(diagramTone('auto', false), 'light');
});

test('mindmap palette is high contrast at every depth, branch and theme', () => {
  const luminance = hex => {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  };
  for (const tone of ['light', 'dark']) for (let b = 0; b < 14; b++) for (let depth = 0; depth < 8; depth++) {
    const { fill, ink } = mindmapNodePaint(tone, b, depth);
    const [a, z] = [luminance(fill), luminance(ink)].sort((a, b) => b - a);
    assert.ok((a + .05) / (z + .05) >= 4.5, `${tone}/${b}/${depth}: ${fill} ${ink}`);
  }
  assert.notEqual(mindmapNodePaint('light', 1, 1).fill, mindmapNodePaint('light', 1, 2).fill);
});

test('renderer config stays strict, with layout-time Chinese typography only for mindmaps', () => {
  const config = mermaidThemeConfig('dark', true);
  assert.equal(config.securityLevel, 'strict');
  assert.equal(config.theme, 'base');
  assert.equal(config.themeVariables.darkMode, true);
  assert.ok(config.fontFamily.includes('Microsoft YaHei'));
  assert.equal(mermaidThemeConfig('dark', false).theme, 'neutral');
});

test('tree projection preserves labels, hierarchy, comments and source; assigns branch lineage', () => {
  const source = 'mindmap\n root((中心))\n   %% comment\n   甲\n     子\n   乙\n     "特殊" & <文字>';
  const out = mindmapOutlineToFlowchartLR(source);
  assert.ok(out.includes('mn0 --- mn1'));
  assert.ok(out.includes('mn1 --- mn2'));
  assert.ok(out.includes('mn0 --- mn3'));
  assert.ok(out.includes('am-depth-2,am-branch-0'));
  assert.ok(out.includes('am-depth-2,am-branch-1'));
  assert.ok(!out.includes('comment'));
  assert.ok(out.includes('#34;特殊#34; #38; #60;文字#62;'));
  assert.ok(source.includes('root((中心))'));
});

test('unsupported tree syntax falls back instead of silently corrupting labels', () => {
  for (const source of ['mindmap\n root\n   child:::custom', 'mindmap\n root\n   ::icon(fa fa-book)', 'mindmap\n root\n   "`**bold**`"', 'mindmap\n a\n b'])
    assert.equal(mindmapOutlineToFlowchartLR(source), null);
});
