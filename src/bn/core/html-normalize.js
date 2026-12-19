// HTML/Markdown format normalization, parsing and block conversion utilities.

export function normalizeLegacyHTML(html){
  const document = window.document.implementation.createHTMLDocument("");
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html || "");
  const frag = tpl.content;

  const headingOf = { "note-title": "h1", "h": "h1", "h2": "h2", "h3": "h3", "h4": "h4", "h5": "h5", "h6": "h6" };
  frag.querySelectorAll("p.note-title, p.h, p.h2, p.h3, p.h4, p.h5, p.h6").forEach(p => {
    const cls = [...p.classList].find(c => headingOf[c]) || "h";
    const h = document.createElement(headingOf[cls]);
    h.innerHTML = p.innerHTML;
    p.replaceWith(h);
  });

  frag.querySelectorAll(".art").forEach(art => {
    const kind = [...art.classList].find(c => ["tbl","mm","story","todo","img","callout"].includes(c)) || "story";
    const out = document.createDocumentFragment();
    const makeP = (inner, textOnly = false) => {
      const p = document.createElement("p");
      if(textOnly) p.textContent = inner; else p.innerHTML = inner;
      return p;
    };
    if(kind === "todo"){
      const ul = document.createElement("ul");
      art.querySelectorAll(".todo-row").forEach(row => {
        const li = document.createElement("li");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        if(row.classList.contains("done")) cb.setAttribute("checked", "");
        li.appendChild(cb);
        const txt = row.querySelector(".todo-txt");
        if(txt){
          const span = document.createElement("span");
          span.innerHTML = txt.innerHTML;
          while(span.firstChild) li.appendChild(span.firstChild);
        } else li.appendChild(document.createTextNode(row.textContent));
        ul.appendChild(li);
      });
      if(ul.children.length) out.appendChild(ul);
    } else if(kind === "tbl"){
      const t = art.querySelector("table");
      if(t) out.appendChild(t.cloneNode(true));
    } else if(kind === "mm"){
      const ul = art.querySelector("ul");
      if(ul) out.appendChild(ul.cloneNode(true));
    } else if(kind === "img"){
      const img = art.querySelector("img");
      if(img) out.appendChild(img.cloneNode(true));
    } else {
      const bq = document.createElement("blockquote");
      const lines = kind === "callout" ? [...art.querySelectorAll(".callout-line")] : [];
      if(lines.length) lines.forEach(l => bq.appendChild(makeP(l.innerHTML)));
      else {
        art.querySelectorAll("p").forEach(p => bq.appendChild(makeP(p.innerHTML)));
        if(!bq.children.length && art.textContent.trim()) bq.appendChild(makeP(art.textContent.trim(), true));
      }
      if(bq.children.length) out.appendChild(bq);
    }
    art.replaceWith(out);
  });
  return tpl.innerHTML;
}

export function blockToPlainText(block){
  if(!block) return "";
  if(typeof block.content === "string") return block.content;
  if(Array.isArray(block.content)) return block.content.map(c => (c.type === "text" ? c.text : "")).join("");
  if(Array.isArray(block.children)) return block.children.map(blockToPlainText).join(" ");
  return "";
}

export async function htmlToBlocks(editor, html){
  const document = window.document.implementation.createHTMLDocument("");
  const normalized = normalizeLegacyHTML(html);
  const tpl = document.createElement("template");
  tpl.innerHTML = normalized;
  const isMermaidCodePre = n => n && n.nodeType === 1 && n.tagName === "PRE" && n.children.length === 1 && n.firstElementChild.tagName === "CODE" && /\b(?:language|lang)-mermaid\b/i.test(n.firstElementChild.className || "");
  const hasCustom = tpl.content.querySelector("pre.alongside-mermaid, pre.alongside-mindmap") || [...tpl.content.querySelectorAll("pre")].some(isMermaidCodePre);
  if(!hasCustom){
    let blocks = [];
    try{ blocks = await editor.tryParseHTMLToBlocks(normalized); }catch(e){ console.warn("[BN] HTML 解析失败，退回纯文本段落:", e.message); }
    if(blocks && blocks.length) return blocks;
    const text = normalized.replace(/<[^>]*>/g, "\n").trim();
    return text ? [{ type: "paragraph", content: text }] : [{ type: "paragraph" }];
  }

  const segs = [];
  let buf = [];
  const flush = async () => {
    if(!buf.length) return;
    const holder = document.createElement("div");
    buf.forEach(n => holder.appendChild(n));
    buf = [];
    if(!holder.textContent.trim() && !holder.querySelector("img,table,ul,ol,h1,h2,h3,h4,h5,h6,hr,blockquote")) return;
    try{
      const bs = await editor.tryParseHTMLToBlocks(holder.innerHTML);
      if(bs && bs.length){ segs.push(...bs); return; }
    }catch(e){}
    const text = holder.textContent.trim();
    if(text) segs.push({ type: "paragraph", content: text });
  };
  const isCustomPre = n => n.nodeType === 1 && n.tagName === "PRE" && (n.classList.contains("alongside-mermaid") || n.classList.contains("alongside-mindmap") || isMermaidCodePre(n));
  const walk = async nodes => {
    for(const node of nodes){
      if(isCustomPre(node)){
        await flush();
        const src = node.textContent.trim();
        if(node.classList.contains("alongside-mermaid") || isMermaidCodePre(node)){
          const block = { type: "diagram", props: { engine: "mermaid" }, content: src };
          block.props.layout = node.getAttribute("data-layout") === "radial" ? "radial" : "tree";
          segs.push(block);
        } else segs.push({ type: "mindmap", content: src });
      } else if(node.nodeType === 1 && node.querySelector && (node.querySelector("pre.alongside-mermaid, pre.alongside-mindmap") || [...node.querySelectorAll("pre")].some(isMermaidCodePre))){
        await flush();
        await walk([...node.childNodes]);
      } else buf.push(node.cloneNode(true));
    }
  };
  await walk([...tpl.content.childNodes]);
  await flush();
  return segs.length ? segs : [{ type: "paragraph" }];
}
