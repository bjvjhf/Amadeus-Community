# 本地配置助手指南

工作目标是在完整的 Windows x64 源码包中跑通文字、翻译、语音和可选日记。无需任何角色模型。一次只改当前解压目录，不自动导入旧配置、旧角色或历史记录。

## 可直接复制给 AI 的任务

> 请读本目录的 README.md、AGENTS.md 和 docs/CONFIG.md，检查我是否在包含 package.json 和 package-lock.json 的项目根目录，按顺序安装锁定依赖和 Electron，运行 doctor、离线测试和启动命令。先使用自带文字人设卡和朋友关系，不下载模型或声线。主聊和翻译默认共用 DeepSeek，按我的需要改为兼容 Chat Completions 的地址和模型。告诉我应该在哪个界面填写自己的密钥，不要索取、读取、打印或提交密钥。只有我明确要求才发真实请求。最后报告已通过的阶段、还缺的用户配置，以及哪一步仍需联网验证。

## 执行与验收

1. 用 `node -v`、`npm.cmd -v` 核对环境，建议 Node 24。先确认 `package-lock.json` 存在。新目录执行 `npm.cmd ci`，再执行 `node node_modules/electron/install.js`。已有可用依赖时先执行 `npm.cmd run doctor`，避免无故重装。安装失败先核对错误与下载来源。
2. 在项目根目录运行 `npm.cmd run doctor`。应通过 Node、系统、Electron、场景清单与黑场检查。出现「无模型模式」是正常结果。运行 `npm.cmd test`，确认单元测试、语音回执、第一次启动、重启、切换角色和切回都通过。测试夹具只用临时隔离目录，不访问实际账号或麦克风。
3. 执行 `npm.cmd start`。初次启动应看到客厅、默认角色的问候和聊天输入框。无需为默认文字角色新建卡。接入匹配的授权模型时优先按 docs/LIVE2D.md 使用标准路径，保留默认 ID。用户另需独立配置时可用 `npm.cmd run character -- demo --from-template`。每个新 ID 要单独配置服务。只在用户提出时新建其他角色，执行 `npm.cmd run character -- sora 空` 会创建本地卡，已有卡时会拒绝覆盖。改卡后重启。更换身份必须使用新的 ID。
4. 用户自行完成设置。说明主聊必填、辅助可选、配音另需 Fish 密钥及可用且获授权的声线（配音配置已预填引用 ID，其他角色自行设置）、麦克风另需 ASR 密钥。不要把密码框内容回显到聊天、终端、截图或源码。不要读取或上传应用数据目录。用户允许真实计费后才做在线验收，逐项确认日文回答、中文译文、实际可听音频、转写、日记与重启。
5. 修改口吻只编辑人设文件。模型参数在 [config/live2d.md](config/live2d.md)，初始声线在 [config/voice.md](config/voice.md)。自定义角色使用独立的 `config/id-角色ID/`。两类配置均读 Markdown 中唯一的 JSON 数据块。按[角色说明](docs/CHARACTER.md)保留旧卡。用户需要制作模型时，按[建模指南](docs/RIG.md)准备分层与绑定，`npm.cmd run rig -- 39` 在全新目录导出参数、定格和演示动作，不复制人物资产。
6. 需要检查神态或配音参数时，先看 [参数说明](docs/PERFORMANCE.md)。执行 `npm.cmd run performance` 可离线预览 S3 提示和神态时序。接入已有模型后再用「环境 → 镜头 → 表情与动作」试演，保留用户原有的选择和自定义卡。
7. 故障报告写命令、退出码、阶段和脱敏报错。不要把模拟响应当作真实服务结果，不自动更换网关。只在使用者有授权且提出需求时，按 docs/LIVE2D.md 检查其自备模型。
