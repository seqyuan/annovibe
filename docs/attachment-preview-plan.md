# 附件预览功能 — 实现规划

## 目标

为 annovibe 添加 PDF、DOCX、XLSX、PPTX 文件的预览能力，覆盖两个场景：
1. **FileViewer** — 侧边栏文件浏览器中点击文档时内嵌预览
2. **ChatInput** — 拖拽/粘贴文档文件作为附件，发送前可预览

## 当前状态

| 能力 | 已支持 | 缺什么 |
|---|---|---|
| 图片预览 | ✅ ImageViewer + SSE 实时监听 | — |
| 音频预览 | ✅ AudioViewer + Range 请求 | — |
| 图片拖拽附件 | ✅ useDragDrop + ChatInput.addImages | — |
| 文档预览 | ❌ | 4 个 Viewer 组件 |
| 文档拖拽附件 | ❌ | useDragDrop 扩展 + 附件类型扩展 |

## 技术方案

### 依赖

| 包 | 版本 | 用途 | 许可 |
|---|---|---|---|
| `pdfjs-dist` | 5.x | PDF 渲染到 Canvas | Apache 2.0 |
| `docx-preview` | 0.3.x | DOCX 渲染到 DOM | MIT |
| `xlsx` | 0.20.x | XLSX 解析 + HTML table 渲染 | Apache 2.0 |
| `jszip` | 3.x | PPTX 解压 + XML 解析 | MIT |

### 组件架构

```
components/viewers/
  PdfViewer.tsx      — pdfjs-dist 渲染
  DocxViewer.tsx     — docx-preview 渲染
  XlsxViewer.tsx     — xlsx + 自绘 table
  PptxViewer.tsx     — jszip + XML 解析缩略图
  DocumentToolbar.tsx — 共享工具栏（页码/缩放）

修改:
  FileViewer.tsx     — 扩展名路由到新 Viewer
  ChatInput.tsx      — 扩展拖拽类型 + 文档附件预览
  hooks/useDragDrop.ts — 支持 document/ MIME 类型
  lib/types.ts       — 新增 AttachedDocument 类型
  app/api/files/[...path]/route.ts — 文档文件二进制流
```

### 数据流

**FileViewer 场景：**
```
用户点击文件 → FileViewer → 检测扩展名 → 
  .pdf  → fetch binary → PdfViewer(ArrayBuffer)
  .docx → fetch binary → DocxViewer(ArrayBuffer)
  .xlsx → fetch binary → XlsxViewer(ArrayBuffer)
  .pptx → fetch binary → PptxViewer(ArrayBuffer)
```

**ChatInput 附件场景：**
```
用户拖拽文件 → useDragDrop → FileReader.readAsArrayBuffer → 
  存储 AttachedDocument[] → 聊天框显示文件图标+名称 →
  发送时 base64 编码附加到消息
```

### API 改动

`files/[...path]/route.ts`:
- 新增 `BINARY_DOC_EXTS` 集合（pdf, docx, xlsx, pptx）
- 对文档类型返回 `application/octet-stream` 二进制流（同图片/音频逻辑）
- 移除 256KB 文本限制对文档的影响

### Viewer 组件设计

每个 Viewer 接收统一 Props：
```ts
interface DocumentViewerProps {
  arrayBuffer: ArrayBuffer;
  fileName: string;
}
```

**PdfViewer:**
- 使用 pdfjs-dist 的 `getDocument()` + `getPage()`
- Canvas 逐页渲染
- 工具栏：页码导航 + 缩放

**DocxViewer:**
- 使用 docx-preview 的 `renderAsync()`
- 渲染到容器 div，自动样式

**XlsxViewer:**
- 使用 xlsx 的 `read()` + `sheet_to_html()`
- 渲染为 HTML table，带滚动

**PptxViewer:**
- 使用 jszip 解压 .pptx → 解析 slide XML
- 提取每页文本/形状，渲染为简单预览
- 注意：完整 PPTX 渲染非常复杂，做简化版文本+缩略图即可

### ChatInput 附件改动

当前 `AttachedImage` → 扩展为 `Attachment`：
```ts
type Attachment = 
  | { kind: "image"; data: string; mimeType: string; previewUrl: string; name: string }
  | { kind: "document"; data: ArrayBuffer; fileName: string; mimeType: string; icon: string }
```

- 附件预览区显示文件类型图标 + 文件名
- 发送时文档编码为 base64
- `onSend(message, attachments)` 签名扩展

## 实施步骤

1. ✅ 安装依赖
2. ✅ 创建 `components/viewers/` 目录结构
3. ✅ 实现 DocumentToolbar
4. ✅ 实现 PdfViewer
5. ✅ 实现 DocxViewer
6. ✅ 实现 XlsxViewer
7. ✅ 实现 PptxViewer
8. ✅ 修改 FileViewer 扩展名路由
9. ✅ 修改 files API 支持文档流
10. ✅ 修改 useDragDrop 支持文档类型
11. ✅ 修改 ChatInput 支持文档附件
12. ✅ 修改 lib/types.ts 新增类型
13. ✅ 验证构建通过

## 风险

- **pdfjs-dist worker**: 需要配置 worker 路径，Next.js 需要特殊处理
- **PptxViewer 复杂度**: 完整 PPTX 渲染几乎不可能，只做简单文本提取
- **大文件性能**: 需要限制预览文件大小（建议 50MB）
