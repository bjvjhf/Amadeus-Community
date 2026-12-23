# 配置与验收

## 安装与排错

| 用途 | 准备工作 |
| --- | --- |
| 启动应用 | Windows x64，推荐 [Node.js 24](https://nodejs.org/) x64 和随附的 npm。最低 Node.js 22.12 |
| 首次安装 | 完整解压到新的本地可写目录，双击 `启动公开版.bat` 按 Y。脚本按 `package-lock.json` 安装项目依赖并下载 Electron 45.7.0，需要联网。按 N 退出，不安装 |
| 之后使用 | 双击同一个脚本。已安装的 Electron 直接启动，无需重新下载。也可以在项目目录运行 `npm.cmd start` |
| 显示自备模型 | 按 [Live2D 文档](LIVE2D.md) 准备模型、Cubism Core、PIXI 和 pixi-live2d-display。只有自己用 Zipzi 建模时才需要相应编辑器，使用 Python SDK 时再装对应的 Python |

想用命令行从零安装时，按 [README](../README.md) 操作。`npm ci` 会重建依赖目录，只在新目录中运行。在 PowerShell 运行 `.\启动公开版.bat --check` 可执行本机检查和离线测试，不打开日常窗口。尚未安装时仍会先询问是否下载。

- 不要直接在压缩包内运行。提示缺少 Node.js 时请确认安装的是 x64 版本，在新窗口运行 `node -v` 和 `npm.cmd -v`。
- 如果只中断了 Electron 下载，可以重新双击并确认。脚本不会自动清空已有的依赖目录。提示依赖不完整时，可在新的空目录中重新解压、启动。

- 提示找不到 `package.json`，切到同时包含 `main`、`renderer` 和 `package-lock.json` 的目录。若 PowerShell 禁用脚本，使用 `npm.cmd`。
- `npm ci` 已完成但启动提示缺少 Electron 时，单独运行 `node node_modules/electron/install.js`。若下载中断，检查当前网络到软件包仓库及发行文件服务器的可用性。只有你信任备用镜像时才使用下方临时设置，保留安装器的校验，不更改应用的对话地址。关闭当前 PowerShell 后设置失效。
- `doctor` 报配置错误时，先看提示中的文件名。`live2d.md` 和 `voice.md` 各保留一个 JSON 代码块。若提示人设卡有误，确认 `characters/local.json` 是 UTF-8 JSON，ID 与模板不同。自定义卡损坏时应用停止启动，避免意外使用别人的资料。先备份，再照[模板](CHARACTER.md)修复。
- 文字无回应时，先确认已点「保存设置」。401 或 403 优先查密钥、账号权限，404 查基础路径与模型名，429 查频率或余额。服务拒绝额外参数时把思考强度设为「模型默认」。切换服务站点要重填对应 Key。

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
node node_modules/electron/install.js
npm.cmd run doctor
```

## 账号和密钥去哪里申请

按需申请，三个平台各用自己的账号和密钥。只用文字和字幕就准备第一项。请在官网查看当前服务范围、可用模型与费用，密钥直接粘贴进桌面端的密码框，不要写进人设卡、聊天、截图或仓库。

1. **DeepSeek 负责主聊、翻译和整理。** 登录 [DeepSeek 开放平台的 API Keys 页面](https://platform.deepseek.com/api_keys)，创建一把新密钥。打开应用的「设置 → 模型与服务 → 主对话」，填入密钥，保留官方地址和模型。先发一句短消息。需要自动提炼偏好和会话梗概时，展开「翻译与记忆」，启用辅助模型，再填一次自己的 DeepSeek Key，也可以用同一账号的另一把 Key。两栏均使用 `https://api.deepseek.com` 和 `deepseek-flash`。关闭辅助时普通翻译仍会跟随主对话。日记默认跟随主对话，主动点记录、预览或发送存档指令时才开始整理。详见 [DeepSeek 首次调用](https://api-docs.deepseek.com/)。
2. **Fish Audio 负责把日语台词读出来。** 登录 [Fish 开发者控制台](https://fish.audio/app/developers/get-started/)，选择 **Get your API key**，已有账号也可以去 [API Keys](https://fish.audio/app/api-keys)。把自己的密钥填入「语音合成 · Fish Audio」。[配音文档](../config/voice.md)的 `voice.reference_id` 会预填到「声线 ID」。这个 ID 指向服务上的音色，能否使用取决于账号权限、音色状态和授权。若无法访问或无权使用，替换成自己有权使用的 Fish 语音模型 ID，填写 ID 本身，不粘贴网页地址。保留 `s3-pro-free` 或选择账号支持的型号，保存后开启语音播放。出现 402 先看 API 额度，403 查访问权限，404 核对声线。见 [Fish 快速入门](https://docs.fish.audio/developer-guide/getting-started/quickstart)及 [TTS 参数](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)。
3. **硅基流动负责把麦克风录音转成文字。** 登录 [硅基流动 API 密钥页](https://cloud.siliconflow.cn/account/ak)，点「新建 API 密钥」，复制新密钥，粘贴到「语音输入 · 硅基流动」并保存。在 Windows 隐私设置里允许桌面应用使用麦克风。程序通过 `https://api.siliconflow.cn/v1/audio/transcriptions` 调用 `FunAudioLLM/SenseVoiceSmall`。详见[平台入门](https://docs.siliconflow.cn/docs/userguide/quickstart)和[转写接口](https://docs.siliconflow.cn/docs/api/audio-transcriptions-post)。

**先分别验收。** 先打字看双语字幕，再开配音听日语，最后点麦克风说一句话并结束录音。这样可以区分主聊、合成和转写故障。首次在新 ID 下需要重新配置服务。若密钥已经保存，密码框会清空，检查「已配置」状态即可。

## 按用途填设置

进入「设置 → 模型与服务」，核对页首角色名与 ID。服务字段需要点「保存设置」，密钥留空表示保留。已保存的值只显示是否已配置。选择信任的服务，按需开通，服务商可能按量收费。

| 想做什么 | 配置项 | 如何验收 |
| --- | --- | --- |
| 中文输入、日语回答、中文字幕 | 「主对话」填自己的 [DeepSeek Key](https://platform.deepseek.com/)。基础地址 `https://api.deepseek.com`，模型 `deepseek-flash`，思考选「模型默认」。辅助保持关闭 | 发「今天看了一本星图手册」，检查日语和中文 |
| 独立翻译、自动提炼个人记忆和跨会话梗概 | 展开「翻译与记忆」，启用辅助模型，单独填该接口的密钥、地址和模型。可重复使用自己的 DeepSeek 设置 | 普通翻译优先辅助，辅助失败可能回退主聊。自动提炼与梗概需要启用且填好辅助密钥 |
| 听日语回复 | 「语音合成 · Fish Audio」填自己的 Fish API Key 和获授权的声线 ID，初始型号 `s3-pro-free`。点保存后在「设置 → 对话与语音」开启「播放角色的声音」 | 发送一句短消息。检查系统输出设备、音量、声线权限、服务余额和型号。没填 ID 不发合成请求 |
| 麦克风说话 | 「语音输入 · 硅基流动」填自己的 Key，允许桌面应用访问麦克风。使用 `FunAudioLLM/SenseVoiceSmall` | 点麦克风开始，再点一次结束。输入框空闲时自动发送，有草稿等情况时转写并入草稿 |
| 日记和约定 | 初始为「跟随主对话」，也可在「设置 → 记忆与存档」改选已启用的辅助模型 | 至少完成一轮，在对话标题旁点「记录当前会话」或「先看初稿」。在记忆页看正文、来源和待核对项 |
| 不用 AI 整理也能记住偏好 | 发送「记住：我喜欢看科幻小说。」或在「关于我」手动添加 | 检查「关于我」。明确置顶先于在线回复落盘，可短时撤销。清空个人记忆仍保留原聊天和日记 |

## 开启情绪和口型联动

配音可以单独使用。主聊给出的情绪由主进程转成 Fish 提示。配好模型后，进入「环境 → 镜头 → 表情与动作」，选择是否使用参数联动。旧卡默认沿用之前的表情与动作文件。具体编号、读音词表、口型增益和两种设置的切换见[神态与配音](PERFORMANCE.md)。`npm.cmd run performance` 只在本机计算示例，不访问在线服务。

## 只存了原文，或忘记了约定

- 如果提示「原文已保留」，先查看「设置 → 记忆与存档」。「仅在本地保存原文」开启时不会请求日记模型。希望补写时关掉它，选「跟随主对话」，确认主聊密钥已配置。回到原会话，点击「整理已存原文」或「先看初稿」。在日记列表里点「整理已存原文」只处理已经保存的轮次。切换设置本身不会补发。
- 「查看回忆」负责打开记录。模型调用失败时看收录详情与报错。原会话已经删除或单轮过长时，原文副本仍可能保留，但不能直接补交。不要反复点击付费重试。
- 独立约定不依赖日记是否整理。在「记忆 → 我们的约定」添加“下周日去图书馆”。新开会话，问“周日了，今天要去干嘛没忘吧？”，在「设置 → 高级设置 → 本轮记忆」核对是否提供了待完成约定。一天有多个候选时先确认是哪一件。仅说“周日了”不会主动报行程。此功能按会话中的星期线索检索，不提供后台定时提醒。
- 验证日记联动时，可以再聊“去图书馆想看哪本书”，点「记录当前会话」。查看日记正文是否记录了具体书名，有待核对项就先核对。新开会话问“上回说去图书馆，你想看什么来着？” 如果能唯一匹配，「本轮记忆」会同时显示约定和日记。勾选完成后，问周日的安排不再调用该待办，明确问当时的讨论仍可查到日记。只保存原文不会生成可供回忆的日记。

## OpenAI 兼容服务

主聊和辅助都可改。使用服务提供的基础地址，如 `https://example.invalid/v1`（仅示意），并填准确的模型 ID、该地址对应的 Key，思考选「模型默认」。程序会追加 `/chat/completions`，不要再把这一段填进基础地址。支持 HTTPS 和本机回环 HTTP，不接受内嵌账号、查询串、片段或 HTTP 跳转。兼容服务也要求填写密钥字段。

主聊和字幕使用 Bearer 认证、`messages` 和 `stream:true`。支持标准 SSE 和标明 `application/json` 的完整 Chat Completions 回包。日记请求使用非流式 JSON，要求模型按指令输出结构化内容。只支持 Responses API 的服务、供应商私有消息格式、限制多条 system 消息或拒绝温度／长度参数的模型可能需要适配。图像输入需模型另行支持。搜索和独立识图使用固定的 DeepSeek 端点。

## 哪些内容会被发送

- 不填 Key、不启动实际请求时可检查界面和运行测试。主聊会发送角色设定、近期对话、相关记忆、当前输入、时刻、场景和启用的舞台信息。在线聊天可能触发格式或语言重试。
- 翻译会收到本轮日语、动作和少量上文，关闭字幕显示也可能继续翻译。启用辅助后，偏好提炼和梗概会发送筛选后的对话与相关材料。辅助翻译有回退路径，只配置你愿意接收这些文本的服务。
- 「仅在本地保存原文」初始关闭。点击记录、预览、续写、改稿或发送「（存档）」可能把相关原文、衔接片段或旧稿发送给所选日记模型。开启该选项可停止在线日记整理，普通聊天和已启用的辅助功能仍会调用对应服务。已收录的记忆也可能作为主聊上下文。
- 麦克风录音发给转写服务，合成台词、情绪和声线 ID 发给 Fish。主动发送的图片交给选定识图服务。手动搜索将问题发给 DeepSeek，独立搜索密钥未填时可复用配置的 DeepSeek 官方直连密钥。关闭搜索不关闭识图。
- Windows 在 `%APPDATA%\AmadeusCommunity\profiles\id-<角色ID>\` 保存资料。密钥由 Electron [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 异步加密后写入 `settings.json`。同账户下运行的程序仍可能读取资料。聊天、备份、偏好、日记及导出文件包含可读私人文字。默认导出到此目录下的 `exports`，可在另存对话框改位置。不要分享整个数据目录。撤销密钥应在相应服务平台操作。

## 接口参考

主聊默认值见 [DeepSeek API](https://api-docs.deepseek.com/)。语音合成使用 [Fish 的 TTS 接口](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)，转写使用[硅基流动语音转文本](https://docs.siliconflow.cn/docs/api/audio-transcriptions-post)。可用模型和计费以自己账户为准。
