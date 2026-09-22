/* 构建入口：Markdown 导入解析器的同步产物（alongside-md.js）。
   页面启动期（编辑器岛加载前）就要用 mdToNoteHTMLSafe 升级旧版存档，
   因此与主 bundle 分离，以经典 <script> 同步加载；与岛共享同一源码模块（src/bn/md-import.js），无双份实现。 */
import { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe } from "./bn/md-import.js";
import { diffRevisionText } from "./revision-diff.js";
Object.assign(window, { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe });
window.diffRevisionText = diffRevisionText;
