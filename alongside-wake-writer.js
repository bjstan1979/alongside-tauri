'use strict';
function createWakeWriter({ db, pages }) {
  return async function writeWake(t, r, text, at, audio = []) {
    const wakeStatus = () => db.prepare('SELECT /* tenant:system */ status FROM task_runs WHERE id=?').get(r.id)?.status;
    const stopIfCancelled = () => {
      if (wakeStatus() !== 'running') throw Object.assign(new Error('任务已停止，本轮唤醒页不写入。'), { status: 409 });
    };
    stopIfCancelled();
    const n = db.prepare(`SELECT * FROM notes WHERE user=? AND note_uid=? AND (
      session=? OR EXISTS(SELECT 1 FROM context_bindings b WHERE b.user=notes.user AND b.note_uid=notes.note_uid AND b.session=?)
      OR EXISTS(SELECT 1 FROM context_scope_bindings b JOIN bookshelves sh ON sh.user=b.user AND sh.bookshelf_uid=b.bookshelf_uid
        WHERE b.user=notes.user AND b.session=? AND sh.bookshelf_uid=notes.bookshelf_uid)
    )`).get(t.user, t.note_uid, t.origin_session, t.origin_session, t.origin_session);
    if (!n) throw Object.assign(new Error('原笔记或会话已变化。'), { status: 409 });
    if (db.prepare("SELECT 1 FROM note_revisions WHERE user=? AND note_uid=? AND request_id=? AND tool_name='write_wake_page'").get(n.user, n.note_uid, r.id)) return null;
    stopIfCancelled();
    const p = db.prepare('SELECT p.name FROM notes n JOIN bookshelf_profiles p ON p.user=n.user AND p.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(t.user, t.note_uid);
    db.exec('BEGIN');
    try {
      stopIfCancelled();
      const validAudio = Array.isArray(audio) ? audio.filter(x => x && typeof x.url === 'string' && /^\/images\/audio-[a-z0-9-]+\.[a-z0-9]+$/i.test(x.url) && typeof x.caption === 'string' && x.caption.length <= 300) : [];
      if ((typeof text !== 'string' || !text.trim()) && !validAudio.length) { db.exec('COMMIT'); return null; }
      const out = pages.appendWake({ ...n, session: t.origin_session }, r, text, p?.name, at, validAudio);
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
}
module.exports = { createWakeWriter };
