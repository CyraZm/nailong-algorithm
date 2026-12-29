# 奶龙算法 4.1

双击 [奶龙算法.html](奶龙算法.html) 即可离线运行。图片在本机处理。点击「开始重排」后，画面保持原图，底部显示计算进度。计算完成后自动播放重排动画，按空格暂停或继续。

**完全重排**只需选全身或上半身，始终按目标面积自动取景。裁剪用于选取原图范围，应用后继续自动取景。

**保留背景**适合纯色或缓慢渐变背景的单人照、合照和物品图。在「完全重排」或「主体重排」中打开开关，看到「已识别主体」后点「开始重排」。多排角色会一起拼成一个目标，程序会分辨角色之间的空隙、物品中空处和地面投影。人物可以越过原轮廓，露出的区域用原图背景像素补齐。遇到复杂背景、主体与底色接近或裁剪过紧时，程序可能无法准确分离。

开关默认关闭，重置后恢复原效果。[改动前的 100% 留白版](archive/v4.1-100pct/奶龙算法.html) 和 [对应源码](archive/v4.1-100pct/src) 已单独备份。

运动方式保留「粒子」「流动」「聚散」「直线」。原「浮现」动效并入粒子，旧脚本传入 `emerge` 也会使用粒子。「局部浮现」仍是独立的重排模式。

用 `node tests/check-solid.cjs` 检查不同底色、多排投影和窄缝。安装 Playwright 并备有 Chrome 时，运行 `node tests/check-atlas.cjs` 可用[九张角色和物品图](tests/fixtures/solid-atlas.png)复测两种重排模式、两种构图和四种动效。

「局部浮现」开启自动调节时，会检查轮廓内外新增的孤立色点，通过交换落点减少杂色。用 `node tests/check-spots.cjs` 可复测海滨栈道和向日葵田的自然档。原有对比图和审计数据记录的是这次修复前的版本。

「主体重排」保留 `mode:'obamify'` 接口，支持上半身和全身。示例库新增四张用于检查局部拟合的[写实风景](assets/landscapes.jpg)，包括樱花河畔、冰川湖泊、峡谷晚霞和林间溪流。

## 脸颊少铺色，身体靠轮廓浮现

![海滨栈道的脸部放大对比，左为调整前，右为调整后](media/stills/coast-face.png)

同一张「海滨栈道」用鲜明档、256²、标准收敛重排。左图是本次脸颊调整前的预览，右图是 4.1。眼下和嘴角之间的灰蓝块来自海面。新版让平缓的脸颊和脖子多保留原图的颜色，眼睛和嘴线仍然可以借用远处的深色像素。

![每行从左到右是原图、4.0.1 和 4.1 的鲜明档](media/stills/local-update.png)

每行从左到右是原图、4.0.1、4.1。身体内部更多地保留树枝、栈道和屋顶，靠轮廓内侧的明暗渐变提示形状，左侧身体轮廓略有加强。浅色天空中轮廓可能很淡。打开 **局部浮现 → 权重图 → 分区权重**，可单独调整「脸颊」「脖子」「身体内部」和「柔和轮廓」。柔和轮廓默认 105%，其余分区默认 100%。若要对比上一次的效果，把柔和轮廓调回 100%。

指向或轻点画面可以读到本次匹配用的目标权重 W 和原图权重 K。「效果预览」会注明是当前结果还是较小网格的快速预览。调整后点「应用设置」再点「开始重排」。[分区实测](evidence/improvements.json) · [权重图](media/shots/ui-weights.png)

## 雪山草甸的配色与脚下投影

![上排为鲜明，下排为完全重排，左为旧版，右为新版](media/stills/alpine-update.png)

上排是「局部浮现 → 鲜明」，下排是「完全重排 → 全身」。左列为 4.0，右列为 4.1，均使用雪山草甸、256² 和深度收敛。

「鲜明」会根据原图的冷暖色分布减少肩胸蓝点。蓝天占比高时，部分蓝色仍然会出现在画面里。完全重排用去掉地面投影的全身图作参考，风景照沿用此前 100% 的自动取景效果。[查看同图实测](evidence/color.json)

## 上传奶龙原图

上传 [竖版原图](assets/character.jpg) 后选 **完全重排 → 全身**。若上传的是 [正方形裁图](assets/nailong.jpg)，选「上半身」可以核对同一张图。两边采样完全一致时，程序会提示并保持所有像素原位。想看像素移动，试试「示例库 → 香蕉 · 完全重排」。

![左为旧版采样，中为旧版结果，右为新版全身结果](media/stills/framing.png)

上图从左到右是旧版采样、旧版重排结果、新版全身结果。旧版先把竖图居中铺满正方形，眼睛和脚都落在画框外。两种模式还共用一张只到肚子的目标图。新版先检查完整的白底原图，再按主体边界取景，并为完全重排提供全身目标。

## 让奶龙从照片里浮现

![银杏大道原图、鲜明、自然、隐约、留景](media/stills/presets.png)

从左到右为原图、鲜明、自然、隐约、留景。打开「权重图」可以加强细节、锁定景物或关闭自动调节。局部浮现使用上半身目标。自然档对画面改动较小，浅色天空里身体可能偏淡。想让轮廓更清楚，可以选「鲜明」。

| 想看什么 | 打开 |
| --- | --- |
| 全身重排结果 | [香蕉变奶龙](media/banana-full.mp4) · [银杏大道完全重排](media/ginkgo-full.mp4) |
| 局部浮现效果 | [银杏大道](media/ginkgo-local.mp4) · [四档并排动图](media/presets.gif) |
| 同一输入的差别 | [原图、局部、上半身重排、全身重排](media/stills/modes.png) · [四张风景图的原图、3.0 和 4.1](media/stills/landscapes.png) |
| 如何核对结果 | [上传取景测试](evidence/framing.json) · [像素检查](evidence/pixel-audit.json) · [画面误差](evidence/landscapes.json) |
| 接入和制作 | [项目说明清单](项目说明清单.md) · [机器可读索引](project.json) · [视频制作交接](docs/视频制作交接.md) · [高码率导出版](tools/奶龙算法-视频导出版.html) |
| 旧版本 | [4.0.1 网页](archive/v4.0.1/奶龙算法.html) · [3.0 归档](archive/v3/README.md) |

## 怎么核对像素

- 按住 A 查看采样原图，按住 T 查看目标，按 P 打开双向像素追踪。默认银杏大道示例会选中落在眼睛里的一个深棕像素。
- 每个采样像素在每一帧恰好使用一次。取景、补白和缩放发生在采样之前。GIF 和 MP4 有损压缩会改变颜色，逐格核对请用 PNG。
- 网页默认 256²、标准收敛、粒子、6 秒。小网格可选「全局最优 24²」，用于验证当前代价函数，跳过杂点精修。较大网格使用近似求解。

## 复测

离线网页无需安装依赖。开发脚本使用 Node.js 18 或更高版本。下列命令从项目根目录运行。

```sh
node scripts/verify.cjs
node scripts/build.cjs --video
node tests/check-background.cjs
node tests/check-upgrade.cjs
node tests/check-improvements.cjs
node tests/check-color.cjs
node tests/check-pixels.cjs
node tests/check-landscapes.cjs
node scripts/compare.cjs
```

浏览器测试 `node tests/check-framing.cjs`、`node scripts/capture.cjs` 和 `node tests/codec.cjs` 需要本机 Chrome 与 Node 可加载的 Playwright。媒体检查 `node tests/check-media.cjs` 使用 FFmpeg 和 FFprobe。生成的中间文件写入 `generated/`。

局部匹配参考 [Spu7Nix 的 Obamify](https://github.com/Spu7Nix/obamify)。本项目使用用户提供的奶龙原图，独立实现目标取景、分区权重、源图自适应和逐帧像素落位。
