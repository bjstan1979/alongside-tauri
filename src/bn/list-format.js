// BlockNote list items are block types, not TipTap bulletList containers.
const textTypes = new Set(['paragraph', 'heading', 'quote', 'bulletListItem', 'numberedListItem', 'checkListItem']);

export function toggleList(editor, type) {
  if (!['bulletListItem', 'numberedListItem'].includes(type)) return '不支持的列表格式';
  if (!editor.isEditable) return '当前正文不可编辑';
  const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block];
  // Do not silently turn table/image/code/custom blocks into plain text.
  if (!blocks.length || blocks.some(block => !textTypes.has(block.type)))
    return '请选择正文段落或列表文字，不要包含表格、图片或代码块。';
  const target = blocks.every(block => block.type === type) ? 'paragraph' : type;
  try {
    editor.focus();
    editor.transact(() => {
      // Patch only the type: inline marks, links, block IDs and children survive.
      for (const block of blocks) editor.updateBlock(block, {type:target});
    });
    return null;
  } catch (error) { return '列表转换失败：' + (error?.message || '请重试'); }
}
