# Live2D 舞台配置

这里设置模型入口、衣装、表情、动作和口型。程序只读取下方唯一的 JSON 代码块，修改后请保存为 UTF-8，重启应用。

- 没有模型时保留空的 `models`。默认角色会尝试 `assets/live2d/normal/model.model3.json`。指定了 `models.normal` 时优先使用填写的路径。
- 使用自制参数模型时，请按[建模与验收](../docs/RIG.md)设置。没有旧表情文件和动作组时，把 `expressions` 和 `motions` 设为 `{}`，`idle_motion` 设为 `null`，在应用里打开参数联动。
- 调整眉眼、唇形、俯仰和词表见[参数说明](../docs/PERFORMANCE.md)。表内名称和索引需与自己的模型一致。角色设定和声线分别在[人设卡](../characters/template.json)及[配音配置](voice.md)中。

```json
{
  "live2d": {
    "default_outfit": "normal",
    "models": {},
    "outfit_groups": [
      {
        "id": "classic",
        "label": "默认"
      }
    ],
    "outfits": {
      "normal": {
        "label": "常服",
        "short": "常服",
        "group": "classic",
        "stage": "CASUAL"
      }
    },
    "expressions": {
      "neutral": null,
      "normal": null,
      "thinking": "Jitome_Deadpan",
      "smile": "Smile",
      "happy": "Happy_Closed",
      "joy": "Happy_Closed",
      "shy": "Tsundere_Blush",
      "tsundere": "Tsundere_Blush",
      "blush": "Flustered_Blush",
      "flustered": "Flustered_Blush",
      "soft_blush": "Soft_Blush",
      "angry": "Angry_Protest",
      "sad": "Flustered_Sad",
      "surprise": "Puzzled_Curious",
      "puzzled": "Puzzled_Curious",
      "unhappy": "Wary_Frown",
      "serious": "Wary_Frown",
      "serious_speaking": "Jitome_Deadpan",
      "nod": "Smile",
      "smug": "Smug_Tease",
      "wink": "Wink",
      "closed": "Eyes_Closed"
    },
    "motions": {
      "nod": 1,
      "smile": 1,
      "happy": 1,
      "joy": 1,
      "wink": 1,
      "soft_blush": 1,
      "shy": 2,
      "tsundere": 2,
      "blush": 8,
      "flustered": 8,
      "thinking": 3,
      "puzzled": 3,
      "angry": 4,
      "unhappy": 4,
      "sad": 5,
      "closed": 5,
      "surprise": 6,
      "smug": 7,
      "serious": 7,
      "serious_speaking": 7,
      "neutral": 7
    },
    "parameters": {
      "ParamArmPose": "ParamArmPose"
    },
    "lip_sync": {
      "rate": 1,
      "gain": 1,
      "threshold": 0.018
    },
    "idle_motion": 0,
    "expression_offsets": {
      "Smile": {
        "ParamAngleZ": -11,
        "ParamAngleY": 4,
        "ParamBodyAngleZ": 2.2
      },
      "Happy_Closed": {
        "ParamAngleZ": -16,
        "ParamAngleY": 6,
        "ParamBodyAngleZ": 3.2,
        "ParamBodyAngleY": 2
      },
      "Jitome_Deadpan": {
        "ParamAngleX": 8,
        "ParamAngleY": -7,
        "ParamAngleZ": -8,
        "ParamEyeBallX": -0.18,
        "ParamEyeBallY": 0.08
      },
      "Smug_Tease": {
        "ParamAngleX": -11,
        "ParamAngleY": 8,
        "ParamAngleZ": -14,
        "ParamBodyAngleX": 2.5,
        "ParamBodyAngleZ": 2.5,
        "ParamEyeBallX": 0.26,
        "ParamEyeBallY": -0.08
      },
      "Wary_Frown": {
        "ParamAngleX": 10,
        "ParamAngleY": -10,
        "ParamAngleZ": -10,
        "ParamBodyAngleY": -2.2,
        "ParamEyeBallX": -0.14,
        "ParamEyeBallY": 0.16
      },
      "Angry_Protest": {
        "ParamAngleX": 12,
        "ParamAngleY": -12,
        "ParamAngleZ": -13,
        "ParamBodyAngleY": -2.8,
        "ParamBodyAngleZ": 2.4,
        "ParamEyeBallY": 0.2
      },
      "Tsundere_Blush": {
        "ParamAngleX": -19,
        "ParamAngleY": -10,
        "ParamAngleZ": 15,
        "ParamBodyAngleX": 3.6,
        "ParamBodyAngleZ": -3.2,
        "ParamEyeBallX": 0.56,
        "ParamEyeBallY": -0.16
      },
      "Flustered_Blush": {
        "ParamAngleX": 16,
        "ParamAngleY": -15,
        "ParamAngleZ": -17,
        "ParamBodyAngleX": -3.8,
        "ParamBodyAngleY": -4.2,
        "ParamBodyAngleZ": 3.6,
        "ParamEyeBallX": -0.58,
        "ParamEyeBallY": -0.26
      },
      "Soft_Blush": {
        "ParamAngleX": -7,
        "ParamAngleY": -4,
        "ParamAngleZ": 11,
        "ParamBodyAngleZ": -2.2,
        "ParamEyeBallX": 0.16,
        "ParamEyeBallY": 0.04
      },
      "Flustered_Sad": {
        "ParamAngleX": -11,
        "ParamAngleY": -15,
        "ParamAngleZ": 12,
        "ParamBodyAngleY": -3.8,
        "ParamBodyAngleZ": -2.4,
        "ParamEyeBallX": -0.26,
        "ParamEyeBallY": -0.26
      },
      "Puzzled_Curious": {
        "ParamAngleZ": 19,
        "ParamAngleY": 7,
        "ParamAngleX": 6,
        "ParamBodyAngleZ": -3.5,
        "ParamEyeBallY": 0.14
      },
      "Eyes_Closed": {
        "ParamAngleY": -11,
        "ParamAngleZ": -7,
        "ParamBodyAngleY": -2.2
      },
      "Wink": {
        "ParamAngleZ": -15,
        "ParamAngleX": -9,
        "ParamAngleY": 5,
        "ParamBodyAngleZ": 3,
        "ParamEyeBallX": 0.16,
        "ParamEyeBallY": 0.05
      }
    },
    "motion_durations": {
      "1": 1650,
      "2": 2650,
      "3": 2300,
      "4": 1950,
      "5": 2650,
      "6": 1650,
      "7": 2500,
      "8": 2750
    },
    "skip_blink": [
      "Happy_Closed",
      "Eyes_Closed",
      "Wink"
    ]
  }
}
```
