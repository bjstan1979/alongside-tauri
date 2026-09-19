"use strict";
const { firefox } = require("playwright");
(async () => {
  const browser = await firefox.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://localhost:8787/alongside-notes.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  await page.evaluate(() => {
    const ed = document.getElementById("editor");
    ed.innerHTML = "<p>第一段比较长的内容，用来下锚点1。</p><p>第二段：点别的地方</p><p>第三段内容</p>";
    ensureBlockIds();
  });
  const pBox = async i => await page.locator(`#editor > p:nth-of-type(${i})`).boundingBox();

  // 下锚点1于第一段末尾位置（badge 加在段末，占宽度）
  let b = await pBox(1);
  await page.keyboard.down("Control");
  await page.mouse.click(b.x + b.width - 30, b.y + b.height/2);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);

  // 普通点击第二段
  b = await pBox(2);
  await page.mouse.click(b.x + 100, b.y + b.height/2);
  await page.waitForTimeout(200);

  // Ctrl+点击第二段的不同水平位置：开头/中间/末尾（badge 邻近场景）
  const results = [];
  for(const [label, frac] of [["开头", 0.1], ["中间", 0.5], ["末尾", 0.92]]){
    const b2 = await pBox(2);
    await page.keyboard.down("Control");
    await page.mouse.click(b2.x + b2.width * frac, b2.y + b2.height/2);
    await page.keyboard.up("Control");
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => ({
      锚点1: state.anchors[0]?.textContent.slice(0,8) || null,
      锚点2: state.anchors[1]?.textContent.slice(0,8) || null,
      toast: document.querySelector(".toast")?.textContent || "",
    }));
    results.push({点击位置: label, ...s});
    // 重置到"只有锚点1"状态继续下一轮
    await page.evaluate(() => {
      if(state.anchors[1]) clearAnchor(1);
      if(!state.anchors[0]){
        // 如果锚点1被取消了，重新下
        const p1 = document.querySelector("#editor > p:nth-of-type(1)");
        setAnchor(0, p1);
      }
    });
  }
  console.log(JSON.stringify(results, null, 2));
  await browser.close();
})().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
