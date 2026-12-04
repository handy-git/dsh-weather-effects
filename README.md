# dsh-weather-effects

让 DSH 壁纸跟着天气变：外面下雨，壁纸上下雨；下雪，飘雪；打雷，闪电。

- 自动定位，默认每小时更新一次
- 12 种天气特效，按天气码自动切换
- 壁纸层渲染，不挡界面、不影响操作
- 顶栏看天气，悬浮看位置，点击开关

配合 `dsh-wallpaper-rotator`（壁纸轮换插件）效果最佳。需要 DSH 0.2.x。

## 安装

```sh
dsh plugin --profile web add https://github.com/handy-git/dsh-weather-effects
```

装完重启 `dsh web`，刷新页面。卸载：

```sh
dsh plugin --profile web remove dsh-weather-effects
```

## 使用

1. 打开「设置 → 天气特效」。
2. 输入城市并回车搜索，或点「使用我的位置」。
3. 选刷新间隔（默认 60 分钟），按需调强度、不透明度。

顶栏会显示天气图标、文字和温度：

- **鼠标悬浮**：看当前定位；
- **点击**：开关特效（开启为实心图标，关闭带一条斜杠）。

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

## 设置项

| 设置 | 说明 |
| --- | --- |
| 启用 | 总开关，也可点顶栏切换 |
| 位置 | 城市名或经纬度，带坐标时优先坐标 |
| 刷新间隔 | 5～360 分钟，默认 60 |
| 预设 | 自动跟随天气，或锁定某个特效 |
| 强度 / 不透明度 | 粒子数量、特效层透明度 |
| 图层 | 壁纸层（默认）或界面之上 |
| 大风飘动 / 闪电 / 夜间压暗 | 附加效果，默认开启 |
| 雨雪天气显示云 | 关闭后雨雪只保留降水粒子，默认开启 |
| 调试模式 | 顶栏出现预设下拉，实时预览，不保存 |

修改即时生效，无需重启。

## 常见问题

**没有特效？** 确认总开关和顶栏图标状态；某些天气（如晴天）本身粒子很少。

**定位不准？** IP 定位只到城市级，直接在设置里搜城市更准。

**耗电吗？** 30fps 上限、页面隐藏自动停帧、系统开启「减少动态效果」时只渲染静态画面。

**天气数据从哪来？** [Open-Meteo](https://open-meteo.com/)，免费且无需 API Key。

## 开发

```sh
node --check lib/index.js
node --check lib/client.js
node scripts/host-smoke.mjs
node scripts/client-smoke.mjs
```

宿主半是 DSH 插件路由，客户端半是 Canvas 2D 特效层。

## 致谢

- [dsh-glass-weather](https://github.com/w-j-y-wjy/dsh-glass-weather)
- [dsh-theme-shelter](https://github.com/ifer47/dsh-theme-shelter)
- [dsh-wallpaper-rotator](https://github.com/liceses/dsh-wallpaper-rotator)
