/* Presentation only: no theme declarations are written into the user's source.
   Keep literal colours inside the SVG so lightbox and HTML export remain portable. */
export const DIAGRAM_FONT = '"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif';
export const MINDMAP_PALETTES = {
  light: {
    paper: "#fbf9f4", ink: "#343b35", root: "#344b43", rootInk: "#fffdf7",
    branches: ["#dfe9df", "#e0e8ed", "#eee3cf", "#eadfda", "#e5e2ed", "#e1e8d5"],
    lines: ["#8aa68f", "#8ea5b4", "#b6a078", "#b79a8e", "#a299b5", "#9ca77e"],
  },
  dark: {
    paper: "#25231e", ink: "#e9e5da", root: "#3b5147", rootInk: "#fff8e9",
    branches: ["#354239", "#343e46", "#473f30", "#453834", "#3e3947", "#3d422f"],
    lines: ["#819e88", "#839eaf", "#ad976f", "#ac8e82", "#9e91b1", "#98a272"],
  },
};

export function diagramTone(theme, systemDark = false) {
  return theme === "night" || ((!theme || theme === "auto") && systemDark) ? "dark" : "light";
}

export function mermaidThemeConfig(tone, mindmap) {
  const p = MINDMAP_PALETTES[tone] || MINDMAP_PALETTES.light;
  if (!mindmap) return { startOnLoad: false, securityLevel: "strict", theme: "neutral" };
  const themeVariables = {
    darkMode: tone === "dark", background: p.paper, fontFamily: DIAGRAM_FONT,
    fontSize: "16px", primaryColor: p.branches[0], primaryTextColor: p.ink,
    primaryBorderColor: p.lines[0], lineColor: p.lines[0], textColor: p.ink,
  };
  for (let i = 0; i < 12; i++) {
    themeVariables["cScale" + i] = p.branches[i % p.branches.length];
    themeVariables["cScaleLabel" + i] = p.ink;
  }
  return {
    startOnLoad: false, securityLevel: "strict", theme: "base", look: "classic",
    fontFamily: DIAGRAM_FONT, themeVariables,
    // Apply typography before Mermaid measures labels, not after SVG layout.
    themeCSS: '.nodeLabel{font-weight:500;} .section-root .nodeLabel,.am-root .nodeLabel{font-weight:650;} p{line-height:1.5;}',
    mindmap: { padding: 18, maxNodeWidth: 176 },
    flowchart: { padding: 18, nodeSpacing: 28, rankSpacing: 64, curve: "basis", wrappingWidth: 176 },
  };
}

function mix(a, b, weight) {
  const channel = i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - weight) + parseInt(b.slice(i, i + 2), 16) * weight).toString(16).padStart(2, "0");
  return "#" + [1, 3, 5].map(channel).join("");
}

export function mindmapNodePaint(tone, branch, depth) {
  const p = MINDMAP_PALETTES[tone] || MINDMAP_PALETTES.light;
  const index = Math.max(0, branch) % p.branches.length;
  return {
    fill: depth === 0 ? p.root : mix(p.branches[index], p.paper, Math.min(0.72, Math.max(0, depth - 1) * 0.32)),
    ink: depth === 0 ? p.rootInk : p.ink,
    line: p.lines[index],
  };
}

export function styleMindmapSVG(svg, tone) {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || doc.querySelector("parsererror")) throw new Error("导图 SVG 无效");
  const p = MINDMAP_PALETTES[tone] || MINDMAP_PALETTES.light;
  root.setAttribute("data-alongside-mindmap", tone);
  root.style.backgroundColor = p.paper;
  const nodes = [...root.querySelectorAll("g.node")];
  const edges = [...root.querySelectorAll("path[data-edge='true']")];
  const treeBranches = new Map(nodes.map(n => [n.id.match(/-mn(\d+)-/)?.[1], Number(n.getAttribute("class")?.match(/am-branch-(\d+)/)?.[1] || 0)]));
  // Native mindmap nodes expose section (branch), edges expose parent/child IDs.
  // Read the rendered graph, not the source: classes/icons/comments stay intact.
  const depths = new Map();
  const children = new Map();
  for (const edge of edges) {
    const ids = /^edge_(\d+)_(\d+)$/.exec(edge.getAttribute("data-id") || "");
    if (ids) {
      if (!children.has(ids[1])) children.set(ids[1], []);
      children.get(ids[1]).push(ids[2]);
    }
  }
  const nativeRoot = nodes.find(n => n.classList.contains("section-root"));
  const rootId = nativeRoot?.id.match(/-node_(\d+)$/)?.[1];
  if (rootId != null) {
    depths.set(rootId, 0);
    const queue = [rootId];
    for (let i = 0; i < queue.length; i++) for (const child of children.get(queue[i]) || []) {
      if (!depths.has(child)) { depths.set(child, depths.get(queue[i]) + 1); queue.push(child); }
    }
  }
  for (const node of nodes) {
    const classes = node.getAttribute("class") || "";
    const depth = node.classList.contains("am-root") ? 0 : depths.get(node.id.match(/-node_(\d+)$/)?.[1]) ?? Number(classes.match(/am-depth-(\d+)/)?.[1] || 1);
    const branch = Number(classes.match(/(?:section-|am-branch-)(\d+)/)?.[1] || 0);
    const paint = mindmapNodePaint(tone, branch, depth);
    node.setAttribute("data-map-depth", String(depth));
    node.setAttribute("data-map-branch", String(branch));
    // Only the node's outer geometry. Never recolour label backgrounds or icons.
    for (const shape of node.children) if (["rect", "path", "circle", "polygon"].includes(shape.localName)) {
      shape.style.setProperty("fill", paint.fill, "important");
      shape.style.setProperty("stroke", depth === 0 ? paint.fill : mix(paint.line, p.paper, 0.55), "important");
      shape.style.setProperty("stroke-width", "1px", "important");
      if (shape.localName === "rect") { shape.setAttribute("rx", "10"); shape.setAttribute("ry", "10"); }
    }
    for (const line of node.querySelectorAll(":scope > line")) line.style.opacity = "0";
    for (const label of node.querySelectorAll(".label, .nodeLabel, text, tspan, .nodeLabel *")) {
      label.style.setProperty("color", paint.ink, "important");
      label.style.setProperty("fill", paint.ink, "important");
    }
  }
  for (const edge of edges) {
    const classes = edge.getAttribute("class") || "";
    const branch = nativeRoot ? Number(classes.match(/section-edge-(\d+)/)?.[1] || 0)
      : treeBranches.get(edge.getAttribute("data-id")?.match(/^L_mn\d+_mn(\d+)_/)?.[1]) || 0;
    edge.style.setProperty("stroke", p.lines[branch % p.lines.length], "important");
    edge.style.setProperty("stroke-width", "1.5px", "important");
    edge.style.setProperty("fill", "none", "important");
    edge.style.strokeLinecap = "round";
  }
  return root.outerHTML;
}
