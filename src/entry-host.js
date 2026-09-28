import {bindTurnControls} from './host/turn-controls.js';
// Classic IIFE output keeps both HTTP and file:// startup supported.
import './host/styles.css';
import './host/chat-markdown.css';
import { bindLogging } from './host/logging.js';
import { bindI18n, registerLocaleProvider } from './host/i18n.js';
import { preference } from './host/preferences.js';
import { bindWorkspace } from './host/workspace.js';
import { bindBubble } from './host/bubble.js';
import { bindSelection } from './host/selection.js';
import { bindBacklinks } from './host/backlinks.js';
import { bindChat } from './host/chat.js';
import { bindAgreement } from './host/agreement.js';
import { bindExport } from './host/export.js';
import { bindWord } from './host/word.js';
import { bindSettings } from './host/settings.js';
import { bindAppearance } from './host/appearance.js';
import { bindOauth } from './host/oauth.js';
import { bindHistory } from './host/history.js';
import { bindNotesList } from './host/notes-list.js';
import './host/bookshelf.css';
import { bindBookshelf } from './host/bookshelf.js';
import { bindFormatting } from './host/formatting.js';
import { bindLayout } from './host/layout.js';
import { startHost } from './host/boot.js';
import { bindReferences } from './host/references.js';
import './host/references.css';
import { bindMaterials } from './host/materials.js';
import './host/materials.css';
import './host/guide.css';
import {bindGuide} from './host/guide.js';
import {bindProtection} from './host/protection.js';
import {bindAdmin} from './host/admin.js';
import './host/admin.css';
import './host/note-pages.css';
import {bindNotePages} from './host/note-pages.js';
import {bindTaskSession} from './host/task-session.js';

// Bind after every module is initialized; only then restore the session/editor.
bindLogging();
registerLocaleProvider(() => preference('locale'));   // i18n 保持叶子：locale 由入口注入
bindI18n();   // 尽早应用静态文案（偏好加载完成时会再刷新一次）
bindWorkspace();
bindBubble();
bindSelection();
bindBacklinks();
bindChat();
bindAgreement();
bindExport();
bindWord();
bindSettings();
bindAppearance();
bindOauth();
bindHistory();
bindNotesList();
bindBookshelf();
bindFormatting();
bindLayout();
bindReferences();
bindMaterials();
bindProtection();
bindAdmin();
bindGuide();
bindNotePages();
bindTaskSession();
startHost();

bindTurnControls();
