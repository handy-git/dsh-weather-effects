<div align="center">

<a id="weather-effects"></a>

# <img src="assets/icon.png" width="30" alt=""> dsh-weather-effects

[![GitHub Stars](https://img.shields.io/github/stars/handy-git/dsh-weather-effects?style=for-the-badge&logo=github&logoColor=white&label=GitHub%20Stars&color=f5c542&labelColor=0b1b4f)](https://github.com/handy-git/dsh-weather-effects/stargazers)
[![npm Downloads](https://img.shields.io/npm/dt/dsh-weather-effects?style=for-the-badge&logo=npm&logoColor=white&label=npm%20Downloads&color=4ade80&labelColor=052e16)](https://www.npmjs.com/package/dsh-weather-effects)
[![npm Version](https://img.shields.io/npm/v/dsh-weather-effects?style=for-the-badge&logo=npm&logoColor=white&label=Version&color=3657f5&labelColor=0b1b4f)](https://www.npmjs.com/package/dsh-weather-effects)

[![License: MIT](https://img.shields.io/badge/license-MIT-4d6bfe?style=flat&labelColor=0b1b4f)](https://github.com/handy-git/dsh-weather-effects/blob/main/LICENSE)
[![Source version](https://img.shields.io/github/package-json/v/handy-git/dsh-weather-effects?label=source&color=3657f5&style=flat&labelColor=0b1b4f)](https://github.com/handy-git/dsh-weather-effects/blob/main/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-22%20%2F%2024%2B-238636?style=flat&labelColor=0b1b4f&logo=nodedotjs&logoColor=white)](https://github.com/handy-git/dsh-weather-effects/blob/main/package.json)
[![DSH Plugin](https://img.shields.io/badge/DSH-plugin-4d6bfe?style=flat&labelColor=0b1b4f)](https://github.com/deepseek-ai/deepseek-harness)

**让 DSH 壁纸跟着天气变：外面下雨，壁纸上下雨。**

自动定位，按天气码切换 12 种天气特效：下雪飘雪，打雷闪电。渲染在壁纸层，不挡界面、不影响操作。

<p align="center"><a href="#安装">安装</a> · <a href="#效果">看效果</a> · <a href="#设置项">设置项</a> · <a href="#常见问题">常见问题</a></p>

</div>

## 特点

- 自动定位，默认每小时更新一次
- 天气双渠道：UAPI 聚合优先，Open-Meteo 兜底
- 12 种天气特效，按天气码自动切换
- 壁纸层渲染，不挡界面、不影响操作
- 顶栏看天气，悬浮看位置、体感、湿度、风速与下班天气，点击开关

## 安装

```sh
dsh plugin --profile web add dsh-weather-effects
```

兼容 DSH 0.2.x 与 0.3.x。

装完重启 `dsh web`，刷新页面。卸载：

```sh
dsh plugin --profile web remove dsh-weather-effects
```

## 使用

1. 打开「设置 → 天气特效」。
2. 顶部「当前天气」卡显示地点、温度、体感、湿度与风速，下方选择定位方式：「使用我的位置」走浏览器定位，「自动获取位置」按 IP 定位，「手动输入位置」按省 / 市 / 区三级选择。
3. 选刷新间隔（默认 60 分钟），按需调强度、不透明度。
4. 需要时在「数据渠道」里勾选天气与定位渠道，关闭后不再使用。

顶栏会显示天气图标、文字和温度：

- **鼠标悬浮**：看当前位置，以及体感、湿度、风速（渠道没给就省略），还有今天下班时刻的天气与降水概率（该时刻已过就不显示）；浮层里可直接拖滑条调**当前天气**的强度与不透明度，点「恢复默认」回到全局值；
- **点击**：开关特效（开启为实心图标，关闭带一条斜杠）。

## 数据渠道

设置页「数据渠道」按顺序尝试，可单独关闭，但每组至少保留一个：

| 类型 | 渠道 | 说明 |
| --- | --- | --- |
| 天气 | UAPI 聚合 | 首选，直接给出省 / 市 / 区与体感、湿度、风级 |
| 天气 | Open-Meteo | 兜底，按经纬度取数 |
| 定位 | ip-api | 首选，返回中文地名 |
| 定位 | ipwho.is / ipinfo.io | 备用 |

前一个渠道失败会自动换下一个；全部失败时先显示上一次的缓存数据，并在设置页提示原因。

## 截图

<table>
<tr>
<td align="center" valign="top"><img src="assets/screenshots/settings.jpg" width="260" alt="设置页"><br><sub>设置页</sub></td>
<td align="center" valign="top"><img src="assets/screenshots/rain.jpg" width="260" alt="雨天"><br><sub>雨天</sub></td>
<td align="center" valign="top"><img src="assets/screenshots/snow.jpg" width="260" alt="雪天"><br><sub>雪天</sub></td>
</tr>
</table>

## 效果

<table>
<tr>
<td align="center"><img src="assets/weather/sunny.jpg" width="200" alt="晴天"><br><sub>晴天</sub></td>
<td align="center"><img src="assets/weather/clear-night.jpg" width="200" alt="晴夜"><br><sub>晴夜</sub></td>
<td align="center"><img src="assets/weather/cloudy.jpg" width="200" alt="多云"><br><sub>多云</sub></td>
<td align="center"><img src="assets/weather/fog.jpg" width="200" alt="雾"><br><sub>雾</sub></td>
</tr>
<tr>
<td align="center"><img src="assets/weather/drizzle.jpg" width="200" alt="毛毛雨"><br><sub>毛毛雨</sub></td>
<td align="center"><img src="assets/weather/rain.jpg" width="200" alt="雨"><br><sub>雨</sub></td>
<td align="center"><img src="assets/weather/shower.jpg" width="200" alt="阵雨"><br><sub>阵雨</sub></td>
<td align="center"><img src="assets/weather/sleet.jpg" width="200" alt="雨夹雪"><br><sub>雨夹雪</sub></td>
</tr>
<tr>
<td align="center"><img src="assets/weather/snow.jpg" width="200" alt="雪"><br><sub>雪</sub></td>
<td align="center"><img src="assets/weather/blizzard.jpg" width="200" alt="暴雪"><br><sub>暴雪</sub></td>
<td align="center"><img src="assets/weather/thunder.jpg" width="200" alt="雷暴"><br><sub>雷暴</sub></td>
<td align="center"><img src="assets/weather/hail.jpg" width="200" alt="冰雹"><br><sub>冰雹</sub></td>
</tr>
</table>

默认按天气码自动切换，共 12 种。晴天与晴夜、雨与阵雨、雪与暴雪会按天气强度区分。

雨雪强度由「毛毛雨 / 雨 / 阵雨 / 雷暴」等预设区分，风向下雨丝会左右倾斜；雨过天晴时短暂出现彩虹，春 / 夏 / 秋分别会飘花瓣 / 萤火虫 / 落叶，晴夜偶有流星。这些可以在设置里单独关闭。

## 设置项

| 设置 | 说明 |
| --- | --- |
| 启用 | 总开关，也可点顶栏切换 |
| 位置 | 显示当前地点；可用浏览器定位、IP 自动定位或省市区手动选择 |
| 数据渠道 | 天气 / IP 定位各自可勾选，按顺序尝试，至少保留一个 |
| 刷新间隔 | 5～360 分钟，默认 60 |
| 下班时间 | 16:00～21:00 整点，默认 18:00，用于顶栏悬浮提示 |
| 预设 | 自动跟随天气，或锁定某个特效 |
| 默认强度 / 默认不透明度 | 粒子数量、特效层透明度；未单独调整的天气都用这组值 |
| 按天气调整 | 选一个天气单独设强度与不透明度，覆盖默认值 |
| 图层 | 壁纸层（默认）或前景层（覆盖界面） |
| 大风飘动 / 闪电 / 夜间压暗 | 附加效果，默认开启 |
| 雨雪天气显示云 | 开启后雨雪天气额外显示云层，默认关闭 |
| 季节彩蛋与彩虹 | 雨过天晴彩虹、春夏秋季节粒子和晴夜流星，默认开启 |
| 调试模式 | 顶栏出现预设下拉，实时预览，不保存 |

修改即时生效，无需重启。

## 常见问题

**没有特效？** 确认总开关和顶栏图标状态；某些天气（如晴天）本身粒子很少。

**定位不准？** IP 归属地不对时点「使用我的位置」或「手动输入位置」按省市区选，选到区一级后天气按行政区中心点取数。

**耗电吗？** 30fps 上限、页面隐藏自动停帧、系统开启「减少动态效果」时只渲染静态画面。

**天气数据从哪来？** 默认先用 [UAPI](https://uapis.cn/) 聚合（含省市区、体感、湿度、风级），失败时回落到 [Open-Meteo](https://open-meteo.com/)。两者都免费且无需 API Key。

**某个渠道不可用？** 设置页「数据渠道」里关掉它即可，剩下的渠道会自动接手。

## 致谢

- [dsh-glass-weather](https://github.com/w-j-y-wjy/dsh-glass-weather)
- [dsh-theme-shelter](https://github.com/ifer47/dsh-theme-shelter)
- [dsh-wallpaper-rotator](https://github.com/liceses/dsh-wallpaper-rotator)
