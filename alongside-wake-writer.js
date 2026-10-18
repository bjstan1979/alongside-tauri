'use strict';
/* 唤醒页写入：从 routes-core 抽出，供桥接请求进程与独立任务 worker 共用。
   调用方负责提供 db/pages/skills/saveDataUrlImage；函数自持事务并以 request_id 幂等。 */
function createWakeWriter({ db, pages, skills, saveDataUrlImage }) {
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
    const persisted = [];
    for (const a of audio) {
      const picked = skills.wakeCommands ? await skills.wakeCommands.audio(t.user, t.note_uid, a.run_id, a.name) : null;
      if (!picked) throw Object.assign(new Error('音频文件不存在或已过期：' + a.name), { status: 409 });
      const url = await saveDataUrlImage('data:' + picked.mime + ';base64,' + picked.buf.toString('base64'), t.user);
      persisted.push({ url, caption: a.name });
      stopIfCancelled();
    }
    const p = db.prepare('SELECT p.name FROM notes n JOIN bookshelf_profiles p ON p.user=n.user AND p.bookshelf_uid=n.bookshelf_uid WHERE n.user=? AND n.note_uid=?').get(t.user, t.note_uid);
    db.exec('BEGIN');
    try {
      stopIfCancelled();
      const out = pages.appendWake({ ...n, session: t.origin_session }, r, text, p?.name, at, persisted);
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
}

module.exports = { createWakeWriter };
