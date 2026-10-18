# 后台任务 worker

默认情况下，任务调度器仍在桥接进程内（兼容既有单进程部署）。需要把任务执行与 HTTP 服务隔离时：

```bash
ALONGSIDE_TASK_WORKER=1 node alongside-bridge.js 8787
```

桥接进程会：

1. 设置 `ALONGSIDE_TASKS_IN_PROCESS=0`，关闭自己的调度定时器；
2. 启动 `alongside-task-worker.js` 子进程，崩溃后 1 秒自动重启；
3. 收到 SIGTERM/SIGINT 时一并回收 worker。

worker 与 HTTP 进程共享同一个 SQLite（WAL），只执行 `queued/scheduled/retrying` 的运行记录，不监听端口。任务表使用 `lease_owner / lease_until / heartbeat_at`：

- 领取运行记录是带条件的原子 UPDATE，同一运行不会被两个 worker 同时执行；
- 租约覆盖单次运行的最大时限（默认 30 分钟 + 5 分钟余量）；
- 进程崩溃后，租约过期的运行会被下一次启动的 `recover()` 重新排队；
- `ALONGSIDE_WORKER_ID` 可给每个 worker 一个稳定标识（默认 `pid-<pid>`）。

当前限制：worker 复用桥接的完整运行时装配（模型、搜索、技能、资料索引、唤醒页写入），因此仍与主进程共享程序目录；数据库是唯一跨进程状态。没有引入外部消息队列，任务表本身就是持久队列。
