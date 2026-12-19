//! 原生右键菜单（替代 electron/context-menu.js）。
use serde::Deserialize;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuPayload {
    pub ticket: Option<String>,
    pub link_ticket: Option<String>,
    pub media_ticket: Option<String>,
    pub reader_select_all: bool,
    pub editable: bool,
    pub can_cut: bool,
    pub can_copy: bool,
    pub can_paste: bool,
    pub can_select_all: bool,
}

#[derive(Default)]
pub struct PendingTickets(pub std::sync::Mutex<(Option<String>, Option<String>, Option<String>)>);

fn is_ticket(v: &Option<String>) -> bool {
    matches!(v, Some(s) if s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn store_tickets(app: &AppHandle, t: Option<String>, l: Option<String>, m: Option<String>) {
    if let Some(state) = app.try_state::<PendingTickets>() {
        if let Ok(mut g) = state.0.lock() {
            *g = (t, l, m);
        }
    }
}

pub fn show_context_menu(
    app: &AppHandle,
    window: &WebviewWindow,
    p: ContextMenuPayload,
) -> Result<(), String> {
    let err = |e: tauri::Error| e.to_string();
    if is_ticket(&p.media_ticket) {
        let menu = MenuBuilder::new(app)
            .item(&MenuItemBuilder::with_id("media:copy", "复制").build(app).map_err(err)?)
            .item(&MenuItemBuilder::with_id("media:cut", "剪切").build(app).map_err(err)?)
            .separator()
            .item(&MenuItemBuilder::with_id("media:up", "上移").build(app).map_err(err)?)
            .item(&MenuItemBuilder::with_id("media:down", "下移").build(app).map_err(err)?)
            .separator()
            .item(&MenuItemBuilder::with_id("media:delete", "删除").build(app).map_err(err)?)
            .build()
            .map_err(err)?;
        store_tickets(app, p.ticket, p.link_ticket, p.media_ticket);
        return window.popup_menu(&menu).map_err(err);
    }

    let mut b = MenuBuilder::new(app);
    if is_ticket(&p.link_ticket) {
        b = b
            .item(&MenuItemBuilder::with_id("link:history", "查看这段的来路").build(app).map_err(err)?)
            .item(&MenuItemBuilder::with_id("link:link", "插入双向链接…").build(app).map_err(err)?)
            .separator();
    }
    if is_ticket(&p.ticket) {
        b = b
            .item(&MenuItemBuilder::with_id("sel:chat", "聊聊这句").build(app).map_err(err)?)
            .item(&MenuItemBuilder::with_id("sel:unclear", "说不清这里").build(app).map_err(err)?)
            .separator();
    }
    let sa_id = if p.reader_select_all { "edit:select_all_reader" } else { "edit:select_all" };
    let menu = b
        .item(&MenuItemBuilder::with_id("edit:cut", "剪切").enabled(p.editable && p.can_cut).build(app).map_err(err)?)
        .item(&MenuItemBuilder::with_id("edit:scrap_cut", "剪入废稿箱").enabled(p.editable && p.can_cut).build(app).map_err(err)?)
        .item(&MenuItemBuilder::with_id("edit:copy", "复制").enabled(p.can_copy).build(app).map_err(err)?)
        .item(&MenuItemBuilder::with_id("edit:paste", "粘贴").enabled(p.editable && p.can_paste).build(app).map_err(err)?)
        .item(&MenuItemBuilder::with_id("edit:paste_plain", "粘贴为纯文本").enabled(p.editable && p.can_paste).build(app).map_err(err)?)
        .separator()
        .item(&MenuItemBuilder::with_id(sa_id, "全选").enabled(p.reader_select_all || p.can_select_all).build(app).map_err(err)?)
        .build()
        .map_err(err)?;

    store_tickets(app, p.ticket, p.link_ticket, p.media_ticket);
    window.popup_menu(&menu).map_err(err)
}

pub fn dispatch_menu_event(app: &AppHandle, window: &WebviewWindow, id: &str) {
    let (ticket, link_ticket, media_ticket) = app
        .try_state::<PendingTickets>()
        .and_then(|s| s.0.lock().ok().map(|mut g| (g.0.take(), g.1.take(), g.2.take())))
        .unwrap_or((None, None, None));
    let q = |s: &str| serde_json::to_string(s).unwrap_or_default();
    let js = match id {
        i if i.starts_with("media:") => media_ticket.map(|t| {
            format!("window.__alongsideMediaMenu?.run({},{})", q(&t), q(&i[6..]))
        }),
        i if i.starts_with("link:") => link_ticket.map(|t| {
            format!("window.__alongsidePageLinksMenu?.run({},{})", q(&t), q(&i[5..]))
        }),
        i if i.starts_with("sel:") => ticket.map(|t| {
            format!("window.__alongsideSelectionMenu?.run({},{})", q(&t), q(&i[4..]))
        }),
        "edit:cut" => Some("document.execCommand('cut')".into()),
        "edit:scrap_cut" => Some("window.__alongsideCutToScrap?.()".into()),
        "edit:copy" => Some("document.execCommand('copy')".into()),
        "edit:paste" => Some("window.__alongsidePasteFromClipboard?.(false)".into()),
        "edit:paste_plain" => Some("window.__alongsidePasteFromClipboard?.(true)".into()),
        "edit:select_all" => Some("window.__alongsideSelectAll ? window.__alongsideSelectAll() : document.execCommand('selectAll')".into()),
        "edit:select_all_reader" => Some(
            "(()=>{const r=document.querySelector('#referenceReader #readerContent');if(!r)return;const g=document.createRange();g.selectNodeContents(r);const s=getSelection();s.removeAllRanges();s.addRange(g);})()".into()
        ),
        _ => None,
    };
    if let Some(code) = js {
        let _ = window.set_focus();
        let _ = window.eval(&code);
    }
}
