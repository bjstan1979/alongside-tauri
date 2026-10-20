"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const domain = require("../_domain.js");
const runner = require("../../scripts/run-tests.cjs");
const root = path.resolve(__dirname, "../..");
const domainPath = path.join(root, "test/_domain.js");
const runnerPath = path.join(root, "scripts/run-tests.cjs");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alongside-runners-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "domain.cjs");
  fs.writeFileSync(file, `if(process.env.STUBBORN==='1') setImmediate(()=>{process.removeAllListeners('SIGTERM');process.on('SIGTERM',()=>{});});
  require(${JSON.stringify(domainPath)}).defineDomain(module, {}, {
    args: {origin:'synthetic.js', run(){console.log(JSON.stringify(process.argv.slice(2)));}},
    fail: {origin:'synthetic.js', run(){process.exit(7);}},
    tree: {origin:'synthetic.js', run(){
      const fs=require('node:fs');
      const child=require('node:child_process').spawn(process.execPath,['-e',
        "require('node:fs').writeFileSync(process.env.PIDS+'.grand',String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'});
      fs.writeFileSync(process.env.PIDS,JSON.stringify([process.pid,child.pid]));
      if(process.env.EARLY==='1') setTimeout(()=>process.exit(0),100);
      else {process.on('SIGTERM',()=>{});setInterval(()=>{},1000);}
    }}
  });`);
  return { dir, file, pids: path.join(dir, "pids") };
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    // Linux retains dead orphans as zombies until init reaps them; they cannot execute.
    if (process.platform === "linux" && fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].startsWith("Z")) return false;
    return true;
  } catch (error) { if (["ESRCH", "ENOENT"].includes(error.code)) return false; throw error; }
}
async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await delay(20); }
  assert.fail("condition did not become true before deadline");
}
function launch(file, args, env) {
  const child = spawn(process.execPath, [file, ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", c => { output += c; });
  child.stderr.on("data", c => { output += c; });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, output }));
  });
  return { child, done };
}

test("strict target syntax and preserved discovery APIs", () => {
  for (const spec of ["", "unit/", "unit:x", "browser/chat/extra", "browser/chat:", "browser/chat:x:y", "../unit", "integration/bookshelves:", "browser/chat: ,", "browser/chat:x,,y"]) {
    assert.throws(() => runner.parseTarget(spec), spec);
  }
  assert.equal(runner.parseTarget("unit").file, null);
  assert.equal(runner.parseTarget("integration/bookshelves").kind, "test");
  assert.ok(runner.scanLayer("integration").tests.includes("integration/test-runners"));
  assert.ok(runner.listTargets().includes("integration"));
  const names = runner.suitesOf("browser", "chat");
  assert.ok(names.length);
  assert.equal(runner.plan([`browser/chat:${names[0]}`, `browser/chat:${names[0]}`]).length, 1);
  for (const args of [["--suite"], ["--suite", ""], ["--suite", ","], ["--wat"], ["--suite", "ok", "extra"]]) assert.throws(() => domain.pickSuites(["ok"], args));
  assert.throws(() => domain.pickSuites([], []));
});

test("CLI rejects flags, missing values and empty filtered runs", async t => {
  const f = fixture(t);
  for (const args of [["--suite"], ["--suite", ""], ["--suite", "args,"], ["--wat"], ["--list", "extra"], ["args"]]) {
    assert.notEqual(spawnSync(process.execPath, [f.file, ...args]).status, 0, JSON.stringify(args));
  }
  for (const args of [["--only"], ["--list", "--wat"], ["unit", "--only", "domains"], ["unit", "--wat"], ["unit/extra/path"]]) {
    const result = spawnSync(process.execPath, [runnerPath, ...args]);
    assert.notEqual(result.status, 0, JSON.stringify(args));
  }
});

test("numeric options reject invalid values without clamping", () => {
  for (const value of ["", "0", "-1", "NaN", "Infinity", "1.5", " 2", "2147483648"]) {
    assert.throws(() => domain.positiveInteger(value, 1, "timer"), value);
  }
  assert.equal(domain.positiveInteger("1", 10, "timer"), 1);
  assert.throws(() => domain.positiveInteger("5", 2, "concurrency", 4));
  for (const key of ["TEST_TARGET_TIMEOUT_MS", "TEST_SUITE_TIMEOUT_MS", "TEST_CONCURRENCY"]) {
    for (const value of ["NaN", "Infinity", "1.5", "0", ""]) {
      const result = spawnSync(process.execPath, [runnerPath, "integration/bookshelves"], { env: { ...process.env, [key]: value } });
      assert.notEqual(result.status, 0, `${key}=${value}`);
    }
  }
});

test("arguments survive both runner layers and nonzero failures propagate", async t => {
  const f = fixture(t);
  const r = await runner.runJob({ label: "args", argv: [f.file, "--suite", "args"] }, ["--", "--bless", "a:b", "", "--list"], 3000, false);
  assert.equal(r.ok, true, r.tail);
  assert.ok(r.tail.includes(JSON.stringify(["--bless", "a:b", "", "--list"])), r.tail);
  const failure = await runner.runJob({ label: "fail", argv: [f.file, "--suite", "fail"] }, [], 3000, false);
  assert.equal(failure.ok, false);
  assert.equal(failure.code, 1);
  assert.match(failure.tail, /7/);
  const spawnError = await domain.runOwned([], { executable: path.join(f.dir, "missing"), timeoutMs: 3000 });
  assert.equal(spawnError.ok, false);
  assert.match(spawnError.tail, /ENOENT/);
  assert.ok(spawnError.ms < 1500);
});

test("nested Node CLI --test runs real fixtures through the report owner and propagates failures", async t => {
  const f = fixture(t);
  const report = require("../../scripts/test-report.cjs");
  const testFile = path.join(f.dir, "cli fixture.test.cjs");
  const wrapper = path.join(f.dir, "batch.cjs");
  // A real report entry point is not itself inside node:test's child context.
  fs.writeFileSync(wrapper, `delete process.env.NODE_TEST_CONTEXT;require(${JSON.stringify(runnerPath)}).runJob({label:'cli',argv:['--test','--test-reporter=tap',${JSON.stringify(testFile)}]},[],5000,true).then(r=>{process.exitCode=r.ok?0:1});`);
  for (const failing of [false, true]) {
    fs.writeFileSync(testFile, `require('node:test').test('actual nested CLI fixture',()=>{require('node:assert/strict').equal(${failing},false)});`);
    const result = await report.runSegment(`"${process.execPath}" "${wrapper}"`, { timeout: 8000 });
    assert.equal(result.timedOut, false, result.err);
    assert.equal(result.code, failing ? 1 : 0, result.out + result.err);
    assert.match(result.out, /TAP version 13/);
    assert.match(result.out, failing ? /not ok 1 - actual nested CLI fixture/ : /ok 1 - actual nested CLI fixture/);
    assert.doesNotMatch(result.err, /Cannot find module/);
  }
});

test("report owner reaps detached descendants registered through the CLI wrapper", { timeout: 8000 }, async t => {
  const f = fixture(t);
  const report = require("../../scripts/test-report.cjs");
  const wrapper = path.join(f.dir, "report-tree.cjs");
  fs.writeFileSync(wrapper, `process.env.PIDS=${JSON.stringify(f.pids)};process.env.STUBBORN='1';require(${JSON.stringify(runnerPath)}).runJob({label:'tree',argv:[${JSON.stringify(f.file)},'--suite','tree']},[],5000,false).then(r=>{process.exitCode=r.ok?0:1});`);
  const result = await report.runSegment(`"${process.execPath}" "${wrapper}"`, { timeout: 1500 });
  assert.equal(result.timedOut, true, result.out + result.err);
  assert.ok(fs.existsSync(f.pids + ".grand"), "nested suite and grandchild actually started");
  const pids = JSON.parse(fs.readFileSync(f.pids, "utf8"));
  t.after(() => { for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} } });
  await waitFor(() => pids.every(pid => !alive(pid)));
});

test("nested CLI execution waits for ancestor ownership acknowledgement", { timeout: 5000 }, async t => {
  const f = fixture(t);
  const wrapper = path.join(f.dir, "gated.cjs");
  const marker = path.join(f.dir, "executed");
  fs.writeFileSync(wrapper, `require(${JSON.stringify(domainPath)}).runOwned(['-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(marker)},'executed')`)}],{timeoutMs:3000}).then(r=>{process.exitCode=r.ok?0:1});`);
  const child = spawn(process.execPath, [wrapper], {
    env: { ...process.env, ALONGSIDE_TEST_OWNER: "1" }, stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let output = "";
  child.stdout.on("data", c => { output += c; });
  child.stderr.on("data", c => { output += c; });
  const done = new Promise(resolve => child.on("exit", code => resolve(code)));
  let group;
  t.after(() => {
    child.kill("SIGKILL");
    if (group && process.platform !== "win32") { try { process.kill(-group, "SIGKILL"); } catch {} }
  });
  const request = await new Promise(resolve => child.once("message", resolve));
  group = request.runnerGroup;
  assert.ok(Number.isInteger(group));
  await delay(150);
  assert.equal(fs.existsSync(marker), false, "test code must not execute before the outer owner acknowledges");
  child.send({ runnerAck: request.request });
  assert.equal(await done, 0, output);
  assert.equal(fs.readFileSync(marker, "utf8"), "executed");
});

for (const mode of ["normal", "suite-timeout", "target-timeout", "stubborn-target-timeout", "SIGTERM", "SIGINT", "standalone-SIGTERM", "standalone-SIGINT"]) {
  test(`nested ownership reaps child and grandchild: ${mode}`, { timeout: 8000 }, async t => {
    const f = fixture(t);
    const wrapper = path.join(f.dir, "outer.cjs");
    fs.writeFileSync(wrapper, `require(${JSON.stringify(runnerPath)}).runJob({label:'tree',argv:[${JSON.stringify(f.file)},'--suite','tree']},[],${mode.includes("target-timeout") ? 800 : 5000},false).then(r=>{console.log(JSON.stringify(r));process.exitCode=r.ok?0:1});`);
    const standalone = mode.startsWith("standalone-");
    const { child, done } = launch(standalone ? f.file : wrapper, standalone ? ["--suite", "tree"] : [], {
      PIDS: f.pids, EARLY: mode === "normal" ? "1" : "0", STUBBORN: mode === "stubborn-target-timeout" ? "1" : "0",
      TEST_SUITE_TIMEOUT_MS: mode === "suite-timeout" ? "700" : "5000",
    });
    t.after(() => { if (alive(child.pid)) child.kill("SIGKILL"); });
    await waitFor(() => fs.existsSync(f.pids + ".grand"));
    const pids = JSON.parse(fs.readFileSync(f.pids, "utf8"));
    t.after(() => { for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} } });
    if (mode.includes("SIG")) child.kill(mode.replace("standalone-", ""));
    const result = await done;
    assert.equal(result.code, mode === "normal" ? 0 : mode.endsWith("SIGTERM") ? 143 : mode.endsWith("SIGINT") ? 130 : 1, result.output);
    await waitFor(() => pids.every(pid => !alive(pid)));
  });
}

for (const phase of ["ready", "launch-pending", "close-hangs", "close-rejects"]) {
  for (const signal of phase.startsWith("close-") ? ["SIGTERM"] : ["SIGTERM", "SIGINT"]) {
    test(`shared BrowserServer interruption reaps Chromium: ${phase} ${signal}`, { timeout: 15000 }, async t => {
      const f = fixture(t);
      const tbPath = path.join(root, "test/_tb.js");
      // Patch only this unique child fixture, not the parent or shared files.
      fs.writeFileSync(f.file, `
        const fs = require('node:fs');
        const tb = require(${JSON.stringify(tbPath)});
        const launch = tb.launchBrowserServer;
        tb.launchBrowserServer = async opts => {
          const server = await launch(opts);
          const close = server.close.bind(server);
          server.close = () => {
            fs.appendFileSync(process.env.PIDS + '.closed', 'close\\n');
            return ${JSON.stringify(phase)} === 'close-hangs' ? new Promise(() => {}) :
              ${JSON.stringify(phase)} === 'close-rejects' ? Promise.reject(new Error('synthetic close failure')) : close();
          };
          fs.writeFileSync(process.env.PIDS, String(server.process().pid));
          if (${JSON.stringify(phase)} === 'launch-pending') await new Promise(r => setTimeout(r, 1500));
          return server;
        };
        require(${JSON.stringify(domainPath)}).defineDomain(module, {browser:true}, {
          wait: {origin:'synthetic.js', run(){
            require('node:fs').writeFileSync(process.env.PIDS + '.suite', 'started');
            setInterval(() => {}, 1000);
          }}
        });
      `);
      const { child, done } = launch(f.file, [], {
        PIDS: f.pids, ALONGSIDE_BROWSER_WS: "", ALONGSIDE_SHARE_BROWSER: "1", TEST_SUITE_TIMEOUT_MS: "10000",
      });
      let browserPid;
      t.after(() => {
        if (alive(child.pid)) child.kill("SIGKILL");
        if (browserPid && alive(browserPid)) { try { process.kill(browserPid, "SIGKILL"); } catch {} }
      });
      await waitFor(() => fs.existsSync(f.pids), 10000);
      browserPid = Number(fs.readFileSync(f.pids, "utf8"));
      assert.ok(alive(browserPid), "real Chromium is running before interruption");
      if (phase === "launch-pending") assert.equal(fs.existsSync(f.pids + ".suite"), false);
      else await waitFor(() => fs.existsSync(f.pids + ".suite"));
      const started = Date.now();
      child.kill(signal);
      const result = await done;
      assert.equal(result.code, signal === "SIGTERM" ? 143 : 130, result.output);
      assert.equal(fs.readFileSync(f.pids + ".closed", "utf8"), "close\n", "cleanup runs exactly once");
      await waitFor(() => !alive(browserPid));
      if (phase === "launch-pending") {
        assert.equal(fs.existsSync(f.pids + ".suite"), false, "interrupted launch must not start a suite");
      }
      assert.ok(Date.now() - started < 4000, "browser cleanup is bounded after launch settles");
    });
  }
}
