/* BlockNote / Tiptap 升级隔离层（单一耦合点）。
   目的：集中封装 BlockNote 内部 _tiptapEditor 字段的访问；上游升级改名或调整结构时，
   只需修改本文件，无需逐处翻查 island.jsx / advanced-blocks.js。 */
export function getTiptapEditor(editor) {
  if (!editor) return null;
  return editor._tiptapEditor || null;
}

export function getProseMirrorView(editor) {
  const tt = getTiptapEditor(editor);
  return (tt && tt.view) || null;
}

export function destroyBlockNoteEditor(editor) {
  const tt = getTiptapEditor(editor);
  if (tt && typeof tt.destroy === 'function') tt.destroy();
}
