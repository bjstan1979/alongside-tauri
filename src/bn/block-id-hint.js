// 块 id 抄写错误的相似性提示（2026-10-08 Windows 现场：模型把快照里的
// 0f492992-… 抄成 0f4d2a92-…，一位之差反复重试 4 次近 3 分钟——原错误提示
// 已列出前 12 块正确 id，对强锚定的模型仍不够有力。全文搜索编辑距离 ≤2 的
// 真实块，直接给出"疑似抄写错误 + 正确 id + 逐字符复制"指引，
// 把纠错从"模型自行重读快照"压缩为"当轮一次成功"。）

/* 编辑距离 ≤2 判定：返回真实距离（≤2），超过阈值一律返回 3（哨兵，避免全量 DP）。
   剪枝：长度差 >2 直接判 3；逐行 DP 时行最小值 >2 提前退出。 */
export function editDistanceAtMost2(a, b){
  if(a === b) return 0;
  const m = a.length, n = b.length;
  if(Math.abs(m - n) > 2) return 3;
  let prev = new Array(n + 1), cur = new Array(n + 1);
  for(let j = 0; j <= n; j++) prev[j] = j;
  for(let i = 1; i <= m; i++){
    cur[0] = i;
    let rowMin = cur[0];
    for(let j = 1; j <= n; j++){
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if(cur[j] < rowMin) rowMin = cur[j];
    }
    if(rowMin > 2) return 3;
    [prev, cur] = [cur, prev];
  }
  return prev[n] <= 2 ? prev[n] : 3;
}

/* 在文档块列表里找与 wrongId 编辑距离最近的块（≤2 才算命中）。
   平手取先出现者（更靠前的块更稳定）。 */
export function findSimilarBlockId(wrongId, blocks){
  const wrong = String(wrongId || "");
  if(!wrong || !Array.isArray(blocks)) return null;
  let best = null, bestD = 3;
  for(const b of blocks){
    if(!b || typeof b.id !== "string") continue;
    const d = editDistanceAtMost2(wrong, b.id);
    if(d >= bestD) continue;
    bestD = d; best = b;
  }
  return bestD <= 2 && best ? { block: best, distance: bestD } : null;
}

function plainTextOf(b){
  const walk = c => Array.isArray(c)
    ? c.map(x => typeof x === "string" ? x
        : (x && typeof x.text === "string" ? x.text
        : (x && Array.isArray(x.content) ? walk(x.content) : ""))).join("")
    : (c && typeof c.text === "string" ? c.text : "");
  return walk(b.content).trim().slice(0, 24) || ("（" + b.type + "）");
}

/* 生成提示文案；无命中返回空串（不污染原错误信息）。
   index 为 1 基（与 read_workspace 快照里的 index 属性一致）。 */
export function similarIdHint(wrongId, blocks){
  const hit = findSimilarBlockId(wrongId, blocks);
  if(!hit) return "";
  const pos = Array.isArray(blocks) ? blocks.indexOf(hit.block) + 1 : 0;
  return "疑似 id 抄写错误：文档第 " + pos + " 块是 " + hit.block.id +
    "（编辑距离 " + hit.distance + "，开头「" + plainTextOf(hit.block) + "」）。" +
    "逐字符复制这个 id，不要凭记忆重打：" + hit.block.id + "。";
}
