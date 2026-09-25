/* 浏览器垫片：mammoth/turndown/html-to-docx 内部引用 Node 惯例的裸 global 标识符。
   以 vendored 文件而非 notes.html 内联脚本存在（宿主 HTML 结构不变量：零内联代码），
   defer 时序保证在本文件之后加载的各库执行前生效。 */
window.global = window;
