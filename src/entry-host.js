// Classic IIFE output keeps both HTTP and file:// startup supported.
import './host/styles.css';
import { bindLogging } from './host/logging.js';
import { bindWorkspace } from './host/workspace.js';
import { bindCompanion } from './host/companion.js';
import { bindBubble } from './host/bubble.js';
import { bindSelection } from './host/selection.js';
import { bindBacklinks } from './host/backlinks.js';
import { bindChat } from './host/chat.js';
import { bindAgreement } from './host/agreement.js';
import { bindExport } from './host/export.js';
import { bindSettings } from './host/settings.js';
import { bindAppearance } from './host/appearance.js';
import { bindOauth } from './host/oauth.js';
import { bindHistory } from './host/history.js';
import { bindNotesList } from './host/notes-list.js';
import { bindFormatting } from './host/formatting.js';
import { startHost } from './host/boot.js';
import { bindReferences } from './host/references.js';
import './host/references.css';

// Bind after every module is initialized; only then restore the session/editor.
bindLogging();
bindWorkspace();
bindCompanion();
bindBubble();
bindSelection();
bindBacklinks();
bindChat();
bindAgreement();
bindExport();
bindSettings();
bindAppearance();
bindOauth();
bindHistory();
bindNotesList();
bindFormatting();
bindReferences();
startHost();
