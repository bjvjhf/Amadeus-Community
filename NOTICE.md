# 代码来源与第三方内容

Amadeus Community 是以日常对话为主的非官方桌面项目。名称用于标识作品和兼容服务，未得到官方背书。代码按 [GNU AGPL v3.0](LICENSE.md) 发布。版权由各自贡献者保留，程序按现状提供，不附带担保。

## 上游与修改记录

感谢 [Code-Amadeus/Amadeus](https://github.com/Code-Amadeus/Amadeus) 的贡献者。原项目地址为 [Lucas1479/Amadeus](https://github.com/Lucas1479/Amadeus)。上游第一方源码采用 [AGPLv3](https://github.com/Code-Amadeus/Amadeus/blob/main/LICENSE)，第三方组件依各自的[许可清单](https://github.com/Code-Amadeus/Amadeus/blob/main/LICENSES/README.md)。本项目不代表上游维护团队。

- 本版本沿用和改写了上游 [llm/prompts.py 中的日语语言锁](https://github.com/Code-Amadeus/Amadeus/blob/bab53357475e9e6da1cd2d014134ef4b0c87cc96/llm/prompts.py#L621-L627)，并参考[表情标签](https://github.com/Code-Amadeus/Amadeus/blob/main/llm/emo_presets.py)、[角色配置](https://github.com/Code-Amadeus/Amadeus/blob/main/characters/kurisu.toml)、[资源分层](https://github.com/Code-Amadeus/Amadeus/blob/main/assets/README.md)与[源码发布清单](https://github.com/Code-Amadeus/Amadeus/blob/main/release/source_release_policy.json)。本地调整见[主对话提示](main/main.js)及[角色卡](characters/template.json)。
- 随包的 Fish Audio 声线引用 ID 与[上游公开配置](https://github.com/Code-Amadeus/Amadeus/blob/bab53357475e9e6da1cd2d014134ef4b0c87cc96/electron/src/shared/configCatalog.generated.ts#L2393)一致。它用于标识服务端音色。没有附带音频样本、模型或服务密钥。
- **2026-12-15，Amadeus Community 贡献者修改。** 整理为独立的 Electron 桌面源码包，调整日语和表情提示，改用 JSON 人设卡和朋友起点。加入双语字幕、语音时序、可选舞台、按角色隔离的本地日记与记忆、无模型启动与离线测试。主聊和辅助默认走 DeepSeek 官方接口。公开版不导入旧账号或既有故事。
- **2026-12-22，Amadeus Community 贡献者修改。** 增加可选的数值神态、动态切换、日语口型估时与 S3 分段提示，提供离线参数预览、绑定说明和测试。发布包不含角色模型、贴图、原声、角色动作文件或渲染库。
- **2026-12-23，Amadeus Community 贡献者修改。** 将人设、舞台参数和配音配置分开，增加从公开参数表生成表情、动作曲线及绑定清单的离线工具。工具仅计算数值，不读取原作或用户的角色美术，未随包分发角色工程。
- 发布包含源代码和运行说明。分发修改版时请保留相关版权、许可及修改说明，按许可证提供对应源码。若在网络上运行修改版并允许用户远程交互，请按第 13 节让这些用户能免费取得所运行版本的对应源码。完整条款见随包许可证。

## 素材与外部依赖

| 内容 | 来源与范围 |
| --- | --- |
| 项目自有代码、文档和配置 | 按 [GNU AGPL v3.0](LICENSE.md) 提供发布者有权授权的部分 |
| [随包角色卡](characters/template.json) | 牧濑红莉栖的非官方同人文字设定。涉及原作的人物与作品权利归相应权利人。项目许可不授予原作相关权利，另行使用或传播前请自行核对授权范围 |
| [场景清单](assets/scenes/catalog.json) 和 56 张 PNG | 项目作者使用 AI 生成并选取的环境背景，保留原图中的来源元数据。包括 9 个外出地点、阳台和客厅。未附带角色图像或游戏原画 |
| 纯黑舞台 | 由界面样式绘制，无独立图片文件 |
| Electron 与 npm 依赖 | 见 [Electron 许可](https://github.com/electron/electron/blob/main/LICENSE)和 [package-lock.json](package-lock.json)。安装时下载，若自行打包发行，需另外核对各依赖的许可和随附声明 |
| 可选 Live2D 运行库和编辑器 | [Cubism SDK](https://www.live2d.com/zh-CHS/sdk/license/)、[PIXI](https://github.com/pixijs/pixijs)、[pixi-live2d-display](https://github.com/guansss/pixi-live2d-display)、[Zipzi 2D](https://github.com/getzipzi/zipzi-2d)。获取、集成与发布分别遵循各项目条款 |
| 模型、动作文件、音频、声线和 API | 只在[配音配置](config/voice.md)提供一个 Fish 声线引用 ID，不含声音或模型文件。使用者需自行取得相关权限。服务提供方决定可用性与收费。本项目无权代为授权 |

本项目的代码许可不改变第三方对作品、人物、声音、商标、软件或服务的权利。使用外部内容时请另行核对许可。
