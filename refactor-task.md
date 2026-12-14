# 四人牌局重设计

分支 `codex/ffp-refactorin`，基线 `928064d`，保留 Vue、Socket.IO、SQLite 与正式房和测试房协议。出牌、叫牌、计分、机器人决策与超时策略按现有实现回归。仅在本机隔离数据验证，不改线上服务。

- [x] 读规则、客户端、服务端和历史说明。原版 51 项测试和生产构建通过。
- [x] 建立可复跑基准。分别测算合法应牌搜索与完整对局计算，计时不包含网络或人为等待。
- [x] 优化应牌搜索、机器人计算、房间寻址和战绩查询，验证行为等价。
- [x] 修复 token 暴露、跨房与重连状态、遗留房间和异常输入问题。
- [x] 重做大厅、候场、对局、叫牌、结算与战绩。适配安全区、横竖屏、触控和键盘。
- [x] 在独立数据库进行生产构建、规则对照、浏览器全流程与性能复测，记录上线边界。

## 验证记录

- macOS arm64 本地构建，Node.js 26.3.1 和 22.24.0 测试均为 9 个文件 55 项通过。Node.js 22 在独立目录执行 `npm ci`、`npm run build`、`npm test`、`npm prune --omit=dev` 后以内存数据库启动，首页及健康接口返回 200。依赖审计当次报告 0 项漏洞。
- 对照 `928064d` 遍历 52 张牌取 1 至 5 张的 2,893,163 个组合，识别结果和比较键全部相同，其中 16,851 个合法。另用 4,096 组手牌比较所有候选、次序与最小应牌。1,024 局交替模式的四机器人对战有 76,033 条叫牌、身份揭示、出牌、过牌、名次和结算事件，序列与原版一致。
- 以四个隔离的 Chrome / WebKit 会话从邀请链接进入，实测打花、2 对 2、独打、手动选牌、过牌、刷新续局、断线恢复、标签页接管、结算、重赛、退出、积分榜及战绩详情。另使用长昵称、四位积分和五张桌牌的测试快照，检查两个引擎各 30 种视口下的叫牌、跟牌和旁观状态，共 180 例。快速点牌后切换五种尺寸，手牌选择和顶栏位置保留。axe 在大厅、规则、等待房、牌桌、离开弹窗复扫无报告项。
- 单独启动本机 Node.js 26 生产服务，使用临时 SQLite 文件并同时运行 64 桌、256 个 WebSocket 客户端，按最小单张跟牌。5,890 次出牌和过牌的应答时间 P50 为 2.96 ms、P95 为 5.28 ms、P99 为 7.23 ms。四端结果一致，64 局及 256 条成员索引写入成功，积分和为零，空房已释放，SQLite 完整性检查通过。这是单次短时测试。
- 真机触控、微信内置浏览器、移动运营商网络、Docker/N1、生产容量、故障恢复和公网安全未验收。没有改动线上数据库或部署。

## 性能数据

运行 `npm run build` 后执行 `node scripts/benchmark.cjs`。脚本也接受旧版构建目录，例如 `node scripts/benchmark.cjs /path/to/old/dist/server`。基线从 `928064d` 构建。输入使用固定种子，先预热一批，每组至少 100 ms，取 7 组每批平均耗时的中位数。各批原版与新版校验值相同。

| Node.js | 每批工作量 | 原版 ms | 新版 ms | 加速比 |
|---|---|---:|---:|---:|
| 22.24.0 | 144 组满手、九种桌牌的所有应牌 | 258.0699 | 0.2727 | 946× |
| 22.24.0 | 同一批的最小应牌 | 252.9292 | 0.3192 | 792× |
| 22.24.0 | 8 局四机器人纯计算 | 102.4816 | 0.5975 | 172× |
| 26.3.1 | 144 组满手、九种桌牌的所有应牌 | 294.5770 | 0.2515 | 1,171× |
| 26.3.1 | 同一批的最小应牌 | 293.4232 | 0.3079 | 953× |
| 26.3.1 | 8 局四机器人纯计算 | 114.8884 | 0.6554 | 175× |

以上计时覆盖规则引擎和机器人选择，不包括显示、真人思考、定时延迟或网络。独立的本机 Socket.IO 测试使用 Node.js 26、内存库、4 个 WebSocket 客户端，种子 1 到 8 每批打花 8 局，每人尽量跟最小单张，累计 795 次行动。连接和入房在计时前完成，计时从准备或投票到收到最后一局结算。预热一批后 7 批中位数由 222.29 ms 降到 60.96 ms，约 3.65×。不能据此推断公网速度、首屏速度、帧率或并发容量提升 100 倍。

## 素材

- 大厅和头像使用内置 imagegen 生成，WebP 在本地随应用提供。标题使用 Ma Shan Zheng 的 WOFF2 字符子集，原始文件来自 `@fontsource/ma-shan-zheng`，随包提供 [OFL 文本](client/public/MaShanZheng-OFL.txt)。花形标志、纹样和牌面由项目 SVG 与 CSS 绘制。
- 真实对局的桌面截图见 [ui-preview.png](ui-preview.png)。其他本地预览位于 `.ffp-game/preview/`，不包含在 Git 提交中。

<details>
<summary>内置 imagegen 生成提示与文件</summary>

`client/src/art/lucky-cat.webp` 和 `client/src/art/lucky-cat-small.webp`

> Use case: illustration-story. Square 1:1 full bleed premium illustrated key art for an original Chinese playing-card game. A bold, joyful, iconic graphic. Centered waist-up portrait of a charming fluffy, chubby cream-white calico lucky cat (ginger and deep charcoal markings, appealing triangular ears with pink centers, big curved whiskers, one large expressive glistening amber eye open, other eye winking playfully, smiling with a tiny pink tongue), wearing a magnificent dark jade silk Chinese tang jacket with gold embroidered piping and a red collar with a tiny golden bell. The cat peers over a large, clearly readable fan of exactly FOUR beautiful ivory standard playing cards held in one rounded paw at chest level, the FOUR ACES, A spade, A heart, A club and A diamond, alternating black and vermilion. Other paw resting on table. A big brushed antique gold round sun disc directly behind the head. Luxurious deep petrol green teal backdrop, elegantly swirling gold Chinese auspicious clouds, small drifting petals, gorgeous red camellia blooms and dark turquoise foliage framing the lower sides, a dark green felt table edge in foreground. Rich, playful, very polished commercial board game box art. Beautiful hand-painted vintage East Asian poster meets contemporary collectible packaging illustration, bold striking graphic shapes, subtle grain and fine ink linework, warm gold highlights, soft gouache volumes, expressive, distinctly designed, exquisite detail but strong clean silhouette. Warm cream, muted antique gold, vermilion red accents, blue-black and dark teal green. Keep both ears and entire cards within the central 74% of canvas, with margins all around. Let all four edges fade into very dark teal. No lettering except the A on the aces. No text, no logo, no numbers, no coins, no chips, no interface, no border, no watermark, no extra characters. Not 3D, not photorealistic.

`client/src/art/players.webp`，以大厅插画作为参考

> Use case: illustration-story. Create a SQUARE sprite sheet of exactly 4 DIFFERENT delightful feline avatar portraits, for an original Chinese card game. Use the reference artwork for the illustration style, palette and first cat's identity. Layout strictly two-by-two equal square cells meeting flush at center; NO gutters or borders. Four bold closeup heads and shoulders each centered exactly within their own square cell with both ears inside, faces fill 78 percent, all designed to be cleanly circle cropped. Big readable shapes even at 48px, hand painted gouache, vintage Chinese print grains and luxurious rich highlights, happily expressive and charismatic. Top left is the same winking cream and orange calico cat, red collar, on warm golden background. Top right a confident charcoal-black cat with striking big gold eyes, red Tang jacket on vivid vermilion background. Bottom left a merry orange striped tabby laughing with eyes closed in Chinese jade green jacket on soft mint jade background. Bottom right a fluffy ivory white elegant long-haired cat with blue eyes and a red camellia flower by her ear on muted cornflower blue background. Exactly one cat per cell. No cards, no paws, no other objects, no text or logos or decorations outside the clothing.

</details>
