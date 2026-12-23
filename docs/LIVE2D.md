# 从授权分层图到 Live2D 舞台

文字、配音、日记和记忆可直接跳过本页。需要舞台人物时，只使用自己绘制或许可范围明确覆盖拆层、改编和使用的素材。配音声线另行取得许可。这里给出通用参数和目录示例，不提供任何人物文件、素材下载地址、游戏解包、解密或专用复刻脚本。

想搭建 39 项常服神态或 28 项握领神态，可先看[部件、编号与动作验收表](RIG.md)，运行 `npm.cmd run rig -- 39` 导出参数、表情与演示动作。舞台参数在 [config/live2d.md](../config/live2d.md)，换模型不需要动人设卡。

## 原项目的素材流程与 Zipzi 的分工

本项目早期处理的《命运石之门 RE:BOOT》角色资料采用 E-mote 的 PSB 容器。它与 Cubism 的 `.moc3` 格式不同。原来的脚本负责整理素材和层级，Zipzi 从分层 PSD 开始建模。只安装 Zipzi 无法直接从游戏目录得到可用的 Live2D。

欢迎支持正版。购买游戏不能单独证明已取得提取、改编或再分发美术资产的许可。请先看所购版本的条款和[Steam 订户协议第 2 节](https://store.steampowered.com/subscriber_agreement/)，有明确授权时使用允许的导出方式。本包保留运行代码和建模方法，不附游戏提取器、解密材料、拆件或人物工程。没有可用分层资料时，可从自绘或受托绘制且授权明确的 PSD 开始。也可以直接用已有授权的模型。

| 阶段 | 原制作脚本做了什么 | 需准备和核对的内容 |
| --- | --- | --- |
| 素材整理 | 读取贴图图集、部件矩形、原点、父子关系、层序和默认姿势，把透明部件还原到同一画布 | 如已有分层 PSD 可跳过。只有散件时需要画布尺寸、各层坐标、锚点与遮挡顺序。纹理图集本身没有完整的形变绑定 |
| 分层重建 | 在中立状态合成参考图，按前后顺序写入 RGB PSD，区分常显层和互斥差分，检查眼睑、颈部、衣领缺口 | 对照全身参考图检查遮挡。需补绘的区域单独列出。保持左右眼、虹膜、眉、上唇、下唇及口腔可分别操作 |
| 参数绑定 | 导入 PSD，重建网格、旋转与曲面变形器，创建闭眼、嘴形、转头、呼吸及可选姿态，按表情切换可见部件 | 重新核对自己的网格与参数范围。互斥图层用单轴阶跃切换，避免两个嘴型叠在一起 |
| 导出接入 | 保存可编辑工程，导出运行包，核对表情、动作、物理和贴图引用 | 只把自己的运行包放在本机，工程、参考图和对话记录都留在发布目录之外 |

**按输入选路线。** 只有 `.model3.json` 和配套文件时走路线一。有获准编辑的分层 PSD 时先走路线二，再回路线一。只有游戏安装文件时，本包没有可用的自动转换入口。

## 路线一，已有可用模型

1. 准备 Cubism 运行时导出目录，至少有 `.model3.json`、`.moc3` 和 PNG 贴图。确认清单内所有引用都完整。把整套目录放到 `assets/live2d/normal/`，保留内部结构。示例入口为 `assets/live2d/normal/model.model3.json`。文件名不同时改舞台文档中的 `live2d.models.normal` 指向实际文件。
2. 从 [Cubism SDK for Web](https://www.live2d.com/en/sdk/download/web/) 取得你有权使用的 Core，按 [SDK 发布许可](https://www.live2d.com/zh-CHS/sdk/license/) 核对用途。此适配器使用 PIXI 6 的传统全局对象接口。参考发行文件为 [pixi.js 6.5.10](https://www.npmjs.com/package/pixi.js/v/6.5.10) 的 `dist/browser/pixi.min.js`、[pixi-live2d-display 0.4.0](https://github.com/guansss/pixi-live2d-display) 的 `dist/cubism4.min.js`。按下列路径放置可信的本地文件，不要把陌生脚本作为模型导入。
3. **默认角色可直接识别标准入口。** 没有本地卡且未显式指定普通模型路径时，重启会自动检查下方标准路径，原有设置和记忆不变。有自定义入口、表情名或动作时，编辑[默认舞台文档](../config/live2d.md)或本地角色的 `config/id-角色ID/live2d.md`。下方 JSON 是 `live2d` 的值。通常只需填写 `live2d.models`，保留其他已匹配的参数。
4. 执行 `npm.cmd run check:model`，修复所有引用缺失、分组或索引问题。重启应用，依次试「环境 → 衣橱」、镜头、手动表情、语音开口与停顿。检查命令能核对文件和引用，无法判断绑定正确性或实际渲染质量。

```text
vendor/live2dcubismcore.min.js
vendor/pixi.min.js
vendor/cubism4.min.js
assets/live2d/normal/model.model3.json
assets/outfit-previews/normal.png   （可选衣橱缩略图）
```

```json
{
  "default_outfit": "normal",
  "models": {"normal": "normal/model.model3.json"},
  "outfit_groups": [{"id": "classic", "label": "默认"}],
  "outfits": {"normal": {"label": "常服", "short": "常服", "group": "classic", "stage": "DEFAULT"}},
  "expressions": {"smile": "Smile"},
  "idle_motion": 0,
  "motions": {"nod": 1}
}
```

## 选择表情驱动方式

接入已有模型后，可按两种方式检查。保留下面的配置即可使用表情和动作文件。想直接驱动参数，在「环境 → 镜头 → 表情与动作」勾选「使用参数联动表情和口型」，按[神态与配音](PERFORMANCE.md)设置 39 项或 28 项神态、动态反应、假名口型和视线。新模式下自动表演不会再叠加舞台文档中的表情文件和大幅说话动作。已有卡不必改 ID。

## 演示版的控制参数

[默认舞台文档](../config/live2d.md)保留了原舞台的 13 个表情名、情绪对应表、头身和视线过渡补偿、眨眼例外，以及 9 个动作位置的约定。这里公开的只有控制参数。真正的表情文件、关键帧、网格和贴图均由模型提供。命名相同也需要检查实际效果。

| 主要触发 | 表情示例 | Default 组索引 | 调度时长 |
| --- | --- | --- | --- |
| 待机 | 原始表情 | 0 | 由动作播放状态决定 |
| 点头、微笑 | `Smile` | 1 | 1650 ms |
| 害羞 | `Tsundere_Blush` | 2 | 2650 ms |
| 思考 | `Jitome_Deadpan` | 3 | 2300 ms |
| 抗议 | `Angry_Protest` | 4 | 1950 ms |
| 难过 | `Flustered_Sad` | 5 | 2650 ms |
| 惊讶 | `Puzzled_Curious` | 6 | 1650 ms |
| 说话时的轻微摇动 | `neutral` 解除表情 | 7 | 2500 ms |
| 慌张 | `Flustered_Blush` | 8 | 2750 ms |

眼睛闭合、眨单眼和闭眼笑时暂停自动眨眼。换姿采用 260 ms 过渡，在 105 ms 切换 `ParamArmPose`。切表情前重置上一表情，并按 `expression_offsets` 平滑补偿视线与头身角度。调度时长限制动作重叠，不改变底层动作速度。

运行 `npm.cmd run check:model -- --list` 查看模型清单声明的表情、动作组、索引和口型、眨眼分组。组名区分大小写。没有声明参数组时，用编辑器查看实际 ID 和范围。命令只能核对清单与引用。

### 模型与演示配置不一致时

模型作者需对照清单修改自己的舞台文档。其他角色的人设、授权模型、声线和调试由使用者自行准备，本项目只演示默认角色。下面是可选的差异配置，按需合并进 `live2d`，保留其他配置。

```json
{
  "parameters": {"ParamMouthOpenY": {"id": "Jaw", "min": 0, "max": 100}, "ParamArmPose": null},
  "lip_sync": {"gain": 1, "rate": 1, "threshold": 0.018},
  "expressions": {"smile": "Joy"},
  "idle_motion": {"group": "Idle", "index": 0},
  "motions": {"nod": {"group": "Gestures", "index": 0, "duration_ms": 1100}}
}
```

整数动作使用 `Default` 组，其他组填 `group` 和 `index`。表情填 `FileReferences.Expressions[].Name`。移除不匹配的偏移表、动作时长和眨眼例外。没有相应动作时把 `idle_motion` 设为 `null`，没有的轴可填 `null`。嘴巴开合不足时可把 `gain` 调至 1.2，过快时将 `rate` 试调到 0.85，停顿仍开口时将 `threshold` 试调到 0.025。每次只改一个值，用同一句话比较。

## 路线二，用 Zipzi 2D 制作

[Zipzi 2D](https://github.com/getzipzi/zipzi-2d/blob/main/README.zh-CN.md) 提供编辑器与 Python SDK。以下按项目验证过的接口形态整理，适用于理解流程。Alpha 版本之间可能变动，请把编辑器和 SDK 配套安装。这里没有附带编辑器或建模工程。

### 配置 Zipzi 与 AI

这里按项目使用的 Python SDK `0.8.0a2` 举例。到 [Zipzi 官方发行页](https://github.com/getzipzi/zipzi-2d/releases) 找到相配的 `v0.8.0-alpha.2` Windows 版，安装编辑器与 CPython 3.14。单独新建一个美术工作目录，放入可用的 `source.psd`，在该目录运行下面的命令。使用其他版本时按对应发布页调整 SDK 版本，不要混用。

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install zipzi==0.8.0a2
.\.venv\Scripts\python.exe -c "from importlib.metadata import version; print(version('zipzi'))"
```

打开编辑器，把工作目录和编辑器可执行文件路径告诉支持 Python 的本地编程助手，参照 [SDK 安装说明](https://github.com/getzipzi/zipzi-2d/blob/main/crates/zipzi-python/README.md) 和 [Agent 指南](https://github.com/getzipzi/zipzi-2d/blob/main/crates/zipzi-python/client/python/zipzi/docs/guide.md)。远程 AI 可能接收素材和截图，请先确认允许发送这些内容。

**可以复制给 AI 的建模任务**

> 只使用我指定且有权改编的分层 source.psd，在单独的工作目录中使用匹配版本的 Zipzi 编辑器、Python SDK 和项目 docs/LIVE2D.md。不要上传素材，不覆盖输入。先列出图层、坐标、遮挡关系和需要补绘的区域，保存一份中立姿势预览。我确认后，依次建立网格和父子变形器，绑定左右眨眼、视线、嘴巴开合、转头与呼吸，分阶段保存新工程。检查闭眼和嘴角是否漏底，嘴部按 0、0.3、0.6、1 采样。对互斥表情检查切换点前后。每一阶段给我看预览和缺项。将运行包导出到新的空目录，报告有损项目和缺失引用。根据实际模型清单生成 live2d 配置建议，不要猜表情名和动作索引。不要读取用户资料、服务配置或密钥。

AI 可协助写脚本和核对参数。缺失图层、嘴部变形、转面质量都需要人工检查。

### 建模步骤

1. **准备分层图。** 从自己有权编辑的源文件分离头、脸、前后发、左右眉眼、虹膜、眼白、上下唇、口腔、颈、躯干和手臂。补齐转头、闭眼、张嘴会露出的遮挡区域。同一画布对齐，部件名称唯一，透明背景，建议 8 位 RGB PSD。单张扁平图需要补绘，不能直接恢复原始绑定。
2. **导入并建网格。** 用编辑器导入 PSD，检查遮挡和绘制顺序。眼皮、嘴角、发梢等形变边界增加网格，大片躯干可以较疏。按身体、颈部、头部、局部五官建立父子变形层级。先做中立姿势，再逐一检查两端极值和对角组合。
3. **绑定。** 先做眼睛与口型，再做转面和呼吸。左右眼独立闭合，嘴部闭合时不露出口腔缝隙。表情优先改变眉眼和嘴形，让说话参数有余量。互斥姿态可用同一轴的阶跃关键帧切换。保存独立的 `.zipzi` 工程。
4. **导出。** 选择 Cubism 运行时目标，导出到全新的空目录，检查缺失材质、物理、裁切蒙版和不支持的特性。用预览器检查中立、极值、表情、眨眼、说话和停止，再整套接入上面的目录。

### 参数起点

下表是 [舞台适配器](../renderer/live2d_stage.js) 的通用控制范围和调试建议。模型原本的参数 ID、默认值和范围应从自己的工程或参数面板核实。自定义 ID 请先在舞台文档的 `live2d.parameters` 中映射。

| 参数 | 建议起点 | 怎么验 |
| --- | --- | --- |
| `ParamAngleX/Y/Z` | 初始 0，范围 −30 到 30 | 左右、上下、歪头各测两端，再测组合 |
| `ParamBodyAngleX/Y/Z` | 初始 0，范围 −10 到 10 | 跟随头部，检查颈部接缝 |
| `ParamEyeBallX/Y` | 初始 0，范围 −1 到 1 | 虹膜不越出眼白 |
| `ParamEyeLOpen/ROpen` | 0 闭眼，1 睁眼 | 左右闭眼分别看 |
| `ParamMouthOpenY` | 0 闭，1 全开 | 先试 0、0.3、0.6、1，再播一句有停顿的台词 |
| `ParamBreath` | 0 到 1 | 胸肩轻微起伏 |
| `ParamArmPose` | 本应用可选自定义轴，0 和 1 两态 | 在切换点检查两套画面是否重叠 |

关闭参数联动时，默认口型在 `beforeModelUpdate` 末段写入，节拍为 `0.58 - 0.48 * abs(sin(t * 10.5))`，以秒计时。音频电平超过 `0.018` 时打开停顿门，静音后逐步把控制交回表情。它模拟发声节奏，不识别音素。读音与视线、表情强弱需按实际模型调试。

### Python SDK 参数速查

| 阶段 | 接口 | 示例参数 |
| --- | --- | --- |
| 启动本地编辑器 | `zipzi.connect` | `start=True`、`host=编辑器可执行文件路径`、`startup_timeout=30.0` |
| 建立工作会话 | `runtime.sessions.create()` | 一次操作使用独立会话 |
| 导入分层图 | `session.import_project` | PSD 路径，`zipzi.values.ImportFormat.PSD`，`job.wait(timeout=120.0)` |
| 保存、重开 | `session.save` / `session.open` | 新工程路径，重开可先等 45 秒 |
| 导出 | `session.export` | 新目录，`zipzi.values.ExportFormat.RUNTIME`，初始 `allow_loss=False`，`job.wait(timeout=150.0)` |

等待超时后先核对编辑器里的任务状态。只有明确接受导出损失时才开启有损转换。导入和导出之间仍需完成美术、网格、形变与参数绑定。
