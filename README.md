# ThinkLens for Zotero · PDF 翻译与双语对照阅读

在 Zotero 阅读器里逐页对照英文论文与中文译文。想看懂一条公式附近的论述，可以保留原版式翻译当前页，也可以选中一句话，划词翻译或让 AI 解释术语。需要精读时，把单篇论文发送到 ThinkLens 网页端，再把知识卡片和批注同步为 Zotero 子笔记。

[下载最新 XPI](https://github.com/yangkaiHandsome/zotero_thinklens/releases/latest/download/zotero-thinklens.xpi) · [安装教程与文件校验](https://www.thinklens.cn/zotero) · [Zotero 中文社区插件商店](https://zotero-chinese.com/plugins/yangkaiHandsome/zotero_thinklens)

[English](README.en.md) · [数据与隐私](PRIVACY.md) · [更新记录](CHANGELOG.md) · [发布清单](docs/RELEASE_CHECKLIST.md)

![Zotero 阅读器中的 PDF 原文和 ThinkLens 中文译文对照](docs/images/reader.png)

Zotero 10.0.11 实机截图。示例论文和译文来自本地测试环境。

## 如何安装 Zotero 翻译插件并连接账号

1. [下载最新安装包](https://github.com/yangkaiHandsome/zotero_thinklens/releases/latest/download/zotero-thinklens.xpi)，或在 [GitHub Releases](https://github.com/yangkaiHandsome/zotero_thinklens/releases) 选择历史版本。清单允许 Zotero 7.0 至 10.0.x，实际测试范围见发布说明。
2. 打开 Zotero → 工具 → 插件，将 XPI 拖入窗口，或从齿轮菜单选择「从文件安装插件」。
3. 打开 PDF，点击「译」或右侧 ThinkLens 面板中的「翻译当前页」。无需登录即可试译 3 页，原版式与清爽文本跨文献共享额度。每次成功重译也会使用 1 页，查看缓存不扣额度。试译译文只在当前会话中缓存。
4. 试用结束后，点击「注册 / 登录」或在设置 → ThinkLens 点击「一键连接 ThinkLens」，在浏览器确认授权。也可以手动绑定个人访问令牌。

插件客户端使用 MIT 许可。试用后的整页翻译以及划词、精读和同步需要 ThinkLens 账号，服务受账号额度和套餐限制，具体以 [ThinkLens](https://thinklens.cn) 账号页面为准。

## 如何在 Zotero 里翻译 PDF 和同步笔记

| 目标 | 操作 | 数据范围 |
| --- | --- | --- |
| 保留图表和公式 | 打开 PDF，点击「译」或右侧 ThinkLens 面板，选原版式并点击「翻译当前页」 | 本地切出的单页 PDF，必要时可退回文本模式 |
| 阅读纯文本 | 选择清爽文本模式再翻译 | 当前页文字 |
| 理解某句话 | 选中文字，点击翻译或解释 | 选文和可用上下文 |
| 在网页端精读 | 右键选中的单篇文献，选择发送到 ThinkLens 网页端 | 可上传整篇论文、书目信息和分类路径 |
| 同步阅读成果 | 右键拉取知识卡片与批注 | 将云端内容写入 Zotero 子笔记，群组成员可能看见 |

翻译通过网络完成，包含文件指纹。页面译文可在本机缓存，设置页支持清空缓存和断开连接。选中文献后按 macOS 的 `Cmd + Shift + T` 或 Windows / Linux 的 `Ctrl + Shift + T` 打开阅读器。

## 本地构建

使用 Node.js 22、npm、zip 和 unzip。在 Windows 上可通过 WSL 构建。

```sh
npm ci
npm run verify
```

验证包含类型检查、代码检查、单元测试、打包和 XPI 内容校验。安装包和更新清单生成在 `dist/`。本地构建不会发布。开发时可运行 `npm run build:dev` 生成带源码映射的目录。高级设置支持可信 HTTPS 服务，本机调试可使用 `http://localhost:8000`。

## 反馈

如果插件帮你读懂了论文，欢迎在 [GitHub 仓库](https://github.com/yangkaiHandsome/zotero_thinklens) 右上角点击 Star 收藏。

请提供操作系统、Zotero 和插件版本、复现步骤。请勿公开上传原始诊断日志、访问令牌或未授权论文。隐私及安全问题请通过[官网](https://www.thinklens.cn)底部的「联系我们」或应用内客服反馈。

[MIT 许可证](LICENSE) 适用于客户端代码。安装包附有依赖许可声明。
