/* 构建入口：把 PM 编辑器模块打进 alongside-pm.js，由 alongside-notes.html 按需加载 */
import { createPMEditor, pmSetFocus, htmlToDoc, htmlToFragment, docToHTML, schema, applyWorkspaceOps, buildBlockSnapshot, ensurePMBlockIds, anchorKey,
  pmApplyHeading, pmToggleMark, pmToggleBulletList, pmSelectionText, pmHasSelection, pmCurrentParaText, pmFlashByQuote, currentPMBlock, getTitleText, setTitleText, pmCalcImagePos, pmInsertImageArt, setMdToPMConverter, TextSelection, docToMarkdown, resetHistory } from "./pm/editor.js";
import { undo, redo } from "prosemirror-history";
window.__alongsidePM = { createPMEditor, pmSetFocus, htmlToDoc, htmlToFragment, docToHTML, schema, undo, redo, applyWorkspaceOps, buildBlockSnapshot, ensurePMBlockIds, anchorKey,
  pmApplyHeading, pmToggleMark, pmToggleBulletList, pmSelectionText, pmHasSelection, pmCurrentParaText, pmFlashByQuote, currentPMBlock, getTitleText, setTitleText, pmCalcImagePos, pmInsertImageArt, setMdToPMConverter, TextSelection, docToMarkdown, resetHistory };
