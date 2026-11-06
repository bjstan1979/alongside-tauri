# 本地自签名 HTTPS

桥接原生支持 HTTPS，不需要另装反向代理。证书由本机生成和自签，不向公共 CA 申请；TLS 只保护传输，访问令牌和用户隔离仍然生效。`/images/` 也校验登录与图片归属；HTTPS 下浏览器的图片专用 Cookie 带有 Secure、HttpOnly 和 SameSite=Strict。

## 生成证书

需要本机 OpenSSL。仓库根目录运行，将实际访问的 IP／域名作为参数传入，不要带协议、端口或路径：

```bash
node scripts/create-local-tls.js 192.168.0.70
```

默认创建 `.alongside-tls/`：目录权限 `0700`，`key.pem` 私钥权限 `0600`，`cert.pem` 是可以分发给客户端的公钥证书。目录已被 Git 忽略，静态服务不会公开其中任何文件。脚本拒绝覆盖已有目录，包括符号链接；重复执行不会悄悄更换服务器身份。

证书使用 RSA 3072 / SHA-256，有效期 365 天；SAN 包含传入的地址及 `localhost`、`127.0.0.1`、`::1`。只为明确提供的地址签发，不自动包含全部网卡或通配域名。IP 变化或新增域名时需要重新签发。

## 启用

```bash
ALONGSIDE_TLS_KEY=.alongside-tls/key.pem \
ALONGSIDE_TLS_CERT=.alongside-tls/cert.pem \
npm start
```

默认新增 `https://192.168.0.70:8443/alongside-notes.html`，原 `http://192.168.0.70:8787` 保留。两个监听器共享同一组路由、鉴权、数据库与 OAuth 凭据，不是两份笔记库。

| 环境变量 | 用途 |
|---|---|
| `ALONGSIDE_TLS_KEY` | PEM 私钥路径，与证书必须同时配置；相对路径基于项目根目录 |
| `ALONGSIDE_TLS_CERT` | PEM 证书路径 |
| `ALONGSIDE_HTTPS_PORT` | HTTPS 端口，默认 `8443` |
| `ALONGSIDE_HOST` | HTTP／HTTPS 共用监听地址，默认 `0.0.0.0` |
| `ALONGSIDE_HTTP_DISABLED=1` | 关闭 HTTP，只提供 HTTPS；必须已配置 TLS |

完全未配置 TLS 时保持原来的 HTTP 启动方式。配置缺项、证书／私钥无法加载或不匹配、端口非法时启动失败，不静默退回 HTTP；监听端口被占用时进程退出。最低协议为 TLS 1.2，不依赖或信任客户端的 `X-Forwarded-Proto` 来判断同源。

systemd 用户服务可以添加独立 drop-in，不必改原 unit。例如 `~/.config/systemd/user/alongside.service.d/https.conf`：

```ini
[Service]
Environment=ALONGSIDE_TLS_KEY=/absolute/path/to/alongside/.alongside-tls/key.pem
Environment=ALONGSIDE_TLS_CERT=/absolute/path/to/alongside/.alongside-tls/cert.pem
Environment=ALONGSIDE_HTTPS_PORT=8443
```

替换成实际路径后运行 `systemctl --user daemon-reload` 和 `systemctl --user restart alongside.service`。防火墙需允许目标设备访问 HTTPS 端口；不要因此扩大其它端口的访问范围。

## 首次访问与信任

自签名证书没有公共信任链，浏览器首次访问会提示无法验证身份。这不等于未加密，但在未核对证书时，也不能确认对方就是自己的服务器。

在服务器本地核对证书信息：

```bash
openssl x509 -in .alongside-tls/cert.pem -noout -dates -fingerprint -sha256 -ext subjectAltName
curl --cacert .alongside-tls/cert.pem https://192.168.0.70:8443/ -o /dev/null
```

核对浏览器所见证书与服务器指纹一致，再为这个站点继续访问或按设备的证书管理方式手动信任 `cert.pem`。不要分发 `key.pem`、关闭浏览器全局证书校验，或把 `curl -k` 成功当作身份验证通过。项目不会擅自修改系统或浏览器信任库。

## 从 HTTP 迁移

HTTP 与 HTTPS（以及不同主机名／端口）是不同浏览器 Origin，localStorage 不互通：

1. 在旧 HTTP 页面确认当前草稿已同步到数据库。若同步失败，先导出／保留内容，不要清除旧浏览器存储。
2. 打开 HTTPS 页面，重新输入同一个桥接访问令牌。库内笔记、来路、对话、资料和服务端 ChatGPT OAuth 授权不需要搬迁；旧的 Google 凭据不读取、不迁移。
3. 模型配置和界面偏好已按用户存入数据库，用同一令牌登录 HTTPS 后会自动恢复。尚未迁移的主账号旧 localStorage 设置，应先在原 HTTP 页面刷新完成迁移；成员账号无归属的旧设置不自动导入，需保存一次。名字与人格在点保存后已同步至当前用户；尚未同步的旧本地人格应先在原页面点保存。ChatGPT 授权未失效时不必重新登录。
4. 确认 HTTPS 下内容及配置正确后，可添加 `ALONGSIDE_HTTP_DISABLED=1` 并重启来关闭旧 HTTP。保留 HTTP 期间，它仍是明文入口，不代表所有流量都已加密。

局域网 HTTP 属于非安全上下文，不能调用 `crypto.randomUUID()`；前台任务窗口及时间工具的标识使用 HTTP 也可用的 `crypto.getRandomValues()`。回归必须使用非 localhost 主机名，因为 localhost HTTP 被浏览器视为安全上下文，无法覆盖这类初始化故障。

默认不重定向 HTTP，不开启 HSTS，避免用户还没迁移草稿或信任自签名证书就被锁出。数据库一致性保护照常工作，但不建议同时在 HTTP 与 HTTPS 两个页面编辑同一篇笔记。

HTTPS 页面直连的 OpenAI 兼容接口也应使用 HTTPS，否则可能被浏览器作为混合内容拦截。Sign in with ChatGPT 的 OAuth 回调仍是 `http://127.0.0.1:1455/auth/callback`，只监听 loopback，不能改成网页的 HTTPS 地址；跨设备或 1455 被占用时手动粘贴完整回调 URL。详见 [OpenAI OAuth](OpenAI-OAuth.md)。

## 续期、回退与验证

到期前用 `--out` 指定一个新的私有目录生成替代证书，例如 `node scripts/create-local-tls.js --out .alongside-tls/next 192.168.0.70`，检查 SAN／有效期后修改服务路径并重启。新证书会有新指纹，客户端可能需要重新信任；不要覆盖还在使用的私钥或不加核对地删除旧配置。

需要回退时仅移除本次 HTTPS drop-in（或取消其中的 TLS／HTTPS-only 配置），daemon-reload 后重启，原 HTTP 入口与数据仍可用。代码回退到不支持 TLS 的版本前也要先处理服务配置。完整备份需保护证书私钥；之前制作的 tarball 不会自动包含后来生成的证书。

`node scripts/run-tests.cjs browser/security:https` 使用 OpenSSL、真实 TLS、隔离 Chrome／SQLite 与模拟模型上游，覆盖 SAN／信任拒绝、私钥权限、禁止覆盖、配置失败关闭、同源鉴权、静态白名单、HTTP／HTTPS 共库、首次登录、保存刷新、OAuth 手动回调、流式工具续接、停止、生图及仅 HTTPS 模式。Chrome 测试上下文单独接受测试证书；Node HTTPS 检查使用明确的公钥证书且不关闭校验。离线／模拟测试不替代客户端设备的网络、证书信任与真实 ChatGPT 账号验收。
