/* Cross-runtime browser contract: keep compatibility globals documented in one place. */
export const EDITOR_CONTRACT_VERSION = 5;
export const RUNTIME_GLOBALS = Object.freeze({
  pm: '__alongsidePM',
  bn: '__alongsideBN',
  view: 'pmView',
  editGuard: '__alongsideEditGuard',
  testHook: '__ALONGSIDE_TEST_HOOK__',
});
export const MARKDOWN_GLOBALS = Object.freeze([
  'escT', 'inlineMD', 'diffRevisionText', 'artWrap', 'mdToNoteHTML', 'mdToNoteHTMLSafe',
]);
export const REQUIRED_EDITOR_METHODS = Object.freeze([
  'createPMEditor', 'setEditorHTML', 'settle', 'getTitleText', 'setTitleText',
  'docToMarkdown', 'docToHTML', 'supports',
]);
