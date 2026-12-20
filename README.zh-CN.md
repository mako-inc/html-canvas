<p align="center">
  <img src="docs/cover-zh.webp" width="100%" alt="HTML Canvas。把第一组 B 的搜索快捷键、第二组 B 的浅绿选中行和第三组 D 的浮动面板组合成一个侧栏。">
</p>

<p align="center">
  <strong>把能点、能输入的 HTML 原型放在一起比较，选好细节，贴上批注，让 AI 接着改。</strong>
</p>
<p align="center">
  <a href="https://raw.githubusercontent.com/tt-a1i/html-canvas/main/docs/html-canvas.zip"><strong>下载离线体验包</strong></a> ·
  <a href="README.md">English</a> ·
  <a href="skills/html-canvas/SKILL.md">Agent Skill</a> ·
  <a href="docs/format.md">文件格式与 API</a> ·
  <a href="LICENSE">MIT</a>
</p>

## 试着选一个侧栏

> 搜索框用 **① B**，快捷键一直看得见。选中行用 **② B** 的浅绿色。整个侧栏用 **③ D** 的浮动面板。

解压[体验包](https://raw.githubusercontent.com/tt-a1i/html-canvas/main/docs/html-canvas.zip)，打开 **HTML-Canvas.html**。双击第一组的 B，在搜索框里输入「收藏」。按 Esc 回到画布，点第二组标题，比较四种选中效果。最后双击最右边的定稿，看看三处选择合在一起的效果。

![实际画布，左侧是原稿，中间分三组比较十二个方案，右侧是采用所选设计的示例定稿](docs/sidebar.png)

示例里附了一份已经写好的 `final.html`，方便对照选择和结果。用在自己的项目时，画布负责记录每一处取舍，下一版由你或 AI 根据反馈来写。

体验包里还放了 **Blank.html** 和 **Shanlan.html**。前者是一张空画布，拖进自己的 HTML 就能开始。后者可以单独试用定稿里的侧栏。三个文件都能离线打开，无需安装。

## 用自己的 HTML 开始评审

在项目目录运行下面的命令。需要 Node.js 22 或更高版本。画布无需构建，也没有运行时依赖。

```sh
npx --yes github:tt-a1i/html-canvas ./prototypes
```

<details>
<summary>运行内置示例，或从源码安装命令行工具</summary>

```sh
npx --yes github:tt-a1i/html-canvas --demo
```

每次运行都会生成一份新的临时示例。想在其他项目里直接用 `html-canvas` 短命令，可以先把仓库克隆到本机，再执行 `npm link`。

```sh
git clone https://github.com/tt-a1i/html-canvas.git
cd html-canvas
npm link
```

也可以把下文的 `html-canvas` 换成 `node /仓库路径/bin/html-canvas.mjs`。

</details>

**1. 让 AI 把方案放进同一个目录。** 一个文件对应一个版本，子目录对应分组。文件保存后，画布会自动更新。可以把 [Skill](skills/html-canvas/SKILL.md) 交给编程助手，也可以直接这样说。

> 保留 `prototypes/base.html`。给侧栏做三种搜索框，分别存成独立的 HTML，放到 `prototypes/01-搜索/`。写清各自的取舍，打开 HTML Canvas 让我选。

**2. 在原型里试一遍。** 滚轮缩放，拖动空白处平移。双击原型或点「逐张看」就能操作。界面语言见[语言](#语言)。选「采纳」「弃用」或「保留」，再点「批注」，把意见贴到具体位置。

**3. 让 AI 接着做下一版。** AI 可以读取 `.html-canvas/feedback.md`，也可以运行下面的命令。每条批注都带着文件路径和相对坐标，原型文件保持原样。

```sh
html-canvas feedback ./prototypes
```

> 读一下画布反馈，把我选中的几处设计合到 `prototypes/v2.html`。保留原来的文件，把新版连到我选的侧栏上。

<details>
<summary>如何分组、连线和设置原型尺寸</summary>

```text
prototypes/
├── base.html
├── 01-搜索/
│   ├── A.html
│   └── B.html
└── v2.html
```

普通 HTML 就能显示。想指定预览尺寸、从 `base.html` 连一条线到 `01-搜索/B.html`，可以在 B 的 `<head>` 里写入这些可选标签。

```html
<title>B · 常驻快捷键</title>
<meta name="canvas-width" content="340">
<meta name="canvas-height" content="208">
<meta name="canvas-parent" content="base.html">
<meta name="canvas-description" content="输入前就能看到快捷键。">
```

`canvas-parent` 填相对于画布根目录的完整路径，包括扩展名；合并多个方案时可用逗号分隔多个父文件（如 `01-搜索/B.html, 02-列表/B.html`）。默认视口为 1280 × 800，宽高可分别设为 100 到 4096 的整数。`.html-canvas/state.json` 按路径记录决策和位置，改名后会被视作新版本。

</details>

## 发一个文件就能评审

```sh
html-canvas export ./prototypes --out review.html
html-canvas feedback returned.html
```

对方在浏览器里打开 `review.html`，批注后点「保存副本」，把新文件传回来。离线修改只保存在副本里。想直接把意见贴进聊天，可以点「复制反馈」，复制的文本里不含原型源码。

## 语言

界面支持简体中文、English 和 한국어，默认跟随浏览器语言：`zh` 显示中文，`ko` 显示韩语，其他语言显示英文。点工具栏里的地球按钮可以切换，浏览器会记住你的选择。`--lang` 可以给服务和导出文件指定默认语言，也决定反馈文本的语言。

```sh
html-canvas ./prototypes --lang zh-CN
html-canvas export ./prototypes --out review.html --lang ko
html-canvas feedback ./prototypes --lang en
```

反馈只翻译标题和说明。`[adopt]` 这类决策标记、文件路径和批注坐标在所有语言里都一样，AI 都能解析。不加 `--lang` 时，`feedback` 先用导出文件里的语言，再用 `LANG`；`.html-canvas/feedback.md` 跟随 `LANG`。旧版本导出的评审文件照样可以打开，也能用 `feedback` 读取。

**发送前请检查内容。** 导出的画布包含所有原型源码和批注。只打开可信的 UTF-8 `.html` 或 `.htm` 文件，样式、脚本和图片请内联。相对路径资源、登录流程和同源存储可能无法使用。服务只监听 `127.0.0.1`。预览在隔离的 iframe 中运行，脚本仍可能发起网络请求。

<details>
<summary>其他命令、测试与图片来源</summary>

```sh
html-canvas ./prototypes --reuse --no-open --port 4312
html-canvas url ./prototypes
html-canvas export --blank --out canvas.html
```

按 Ctrl+C 停止服务。在仓库目录运行以下命令可以测试项目、重新生成文档配图和体验包。

```sh
npm test
npm ci
npm run test:browser
npm run docs:render
```

浏览器测试需要本机 Chrome。[配图脚本](scripts/render-readme.mjs) 另需 `cwebp` 和 `zip`，会直接渲染[侧栏示例](examples/sidebar/)中的 HTML。手记内容为虚构，四张风景配图由 AI 生成。

</details>
