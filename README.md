# notion-quick-capture

我们俩的「What we've done together」三秒记录工具。手机主屏一键 → 入 Notion,零服务器,手机直连 Notion API。

当前版本:**v2.4**(配置文件 `couple-log-shortcuts.json`)

## 两个按钮

| 按钮 / 入口 | 行为 |
|------|-----|
| **记一笔 ✏️** ← Google Maps → Share → HTTP Shortcuts | 自动抽店名和地图链接 → 选 Tag(Restaurant 在第一个)→ 餐厅可以顺手评价 + 一句话点评 |
| **记一笔 ✏️** ← 主屏点开 | 弹框写一句「干了什么」→ 选 Tag(库里真实用过的 11 个) |
| **补一笔 📅** ← 主屏点开 | 和手动记一笔一样,多一步选日期(记住上次选的),用来补记以前的事 |

每次写入前有确认弹窗,预览「内容 · Tag · 日期」(Cancel 可以改内容或放弃);空内容不会写入。地图链接存进页面正文,是一个可点的 📍。

**点确认之后**:直接存进 Notion,只弹一句「已记入 ✓ 打开 Notion 查看?」——点 OK 用 Notion app 打开刚写入的页面,点 Cancel 就结束。不会再弹出一大段 JSON(v2.3 及以前会)。

> 打开页面需要手机装了 Notion app。没装的话点 OK 会出现 HTTP Shortcuts 自己的「No app was found」报错,但页面已经存上了。

**没存上时**:弹一个「没存上 ✗」对话框,一句话说原因,例如:

| 情况 | 提示 |
|------|------|
| 没网 / 网络不稳 | 连不上 Notion,联网后再记一次 |
| 超时 | 连 Notion 超时了,可能其实已经存上,先去 Notion 看一眼再决定要不要重记 |
| 401 | Notion 令牌无效或没填 → 去 Global Variables 重新粘贴 `notion_token` |
| 404 | 找不到数据库 → 那个页面的 Connections 没加上 integration |
| 400 | Notion 不接受这条内容 + Notion 给的原因(英文) |
| 429 / 5xx | Notion 限流或出错,稍后再记 |

## 安装(每台手机一次,~5 分钟)

1. **装 app**:Play Store 搜 **HTTP Shortcuts**(作者 Waboodoo,开源)。也装好 **Notion** app。
2. **导入配置**:app 主界面右上 ⋮ → Import / Export(中文界面「导入/导出」)→ **Import from URL**,粘贴:
   ```
   https://raw.githubusercontent.com/yizhouyu/notion-quick-capture/main/couple-log-shortcuts.json
   ```
3. **填 token**:⋮ → **Global Variables**(中文界面「变量」)→ `notion_token` → 粘贴 token(见下方「token 在哪」)
4. **上主屏**:长按 记一笔 → Place on home screen;补一笔同理(想用的话)

## 更新到新版(已经装过的手机)

1. 打开 HTTP Shortcuts → ⋮ → Import / Export → **Import from URL** → 粘贴上面同一个链接 → OK,看到「导入了 2 个快捷方式」之类的提示就好。
2. 不用重填 token,也不用重新放主屏按钮。
3. 确认是新版:主界面「记一笔」下面的说明变成「Maps 分享进来 = 自动抽店名;手动点开 = 自己写一句」。app 顶部的标题可能还显示旧版本号(比如 Couple Log v2.3),这是正常的:合并导入不会改已有的标题。

重新导入时会发生什么(按 HTTP Shortcuts v4.10.0 源码,并在模拟器上实测过):

- **token 不会被清掉**。配置文件里 `notion_token` 是空的,并标了「导出时不含值」;导入时遇到这种变量,app 保留手机里原来的值(`ImportRepository.importVariables`)。
- **按钮不会重复**。「从 URL 导入」固定用合并模式,按 ID 覆盖;记一笔 / 补一笔的 ID 从第一版起就没变过,所以是原地更新。主屏上的按钮指向同一个 ID,导入后自动更新。
- 合并模式**不删**手机上多出来的东西。如果还看到很早以前的「📝 其他」按钮(v1.3 之前的版本),长按 → Delete 删掉即可。
- 如果开了 **Automatic Import**:策略选 Merge。选 Replace 也会保留 token,但会删掉手机上不在这个文件里的其它快捷方式。
- GitHub 的 raw 链接可能缓存几分钟,刚合并完导入拿到的还是旧版就等五分钟再导一次。

## Token 在哪 / 忘了怎么办

- Token 是 Notion 的 integration secret(`ntn_` 开头),在 **[notion.so/my-integrations](https://www.notion.so/my-integrations)** → 点开 `quick-capture` 那个 integration → Configuration → **Internal Integration Secret** → Show / Copy
- **忘了或泄露了**:同一页面可以 **Refresh** 生成新 secret(旧的立即作废),然后在两台手机的 app → Global Variables → `notion_token` 里换成新值
- **第一次建**:New integration → workspace 选书单/数据库所在的那个 → 建完后,去 Notion 里「What we've done together」页面 → 右上 ⋯ → **Connections** → 添加这个 integration(**只连这一个页面**,最小权限:手机丢了也只暴露这一个库)
- 注意:Mac 上 `~/.config/notion/token` 是另一个**全量权限** token(Claude 数据搬运用),和手机这个不是同一个,不要混用

## 改配置

配置文件无任何密钥(token 只存在手机本地变量里)。改完跑测试再 push:

```
node test/run-tests.mjs
```

测试不联网、不用真 token:它在一个模拟的 HTTP Shortcuts 里执行 JSON 里的真实脚本(顺序照 app 源码:准备脚本 → 解析变量 → 请求 → 成功/失败脚本 → 按 `responseHandling` 显示结果),对着模拟的 Notion 跑地图分享的几种文字格式、手动记一笔、补一笔、各种取消、断网、超时、401/400/404/429/5xx;再按 app 的导入规则校验 JSON(字段名、ID、变量、`responseHandling` 等)。加 `--trace` 可以看到每一步弹了什么。

两个快捷方式必须保留 `"responseHandling": {"successOutput": "none", "failureOutput": "none", ...}` 和 `codeOnFailure`:少了它们,app 默认会在全屏窗口里显示 Notion 回的原始 JSON,测试会报错。

## Notion 端 schema

数据库 `What we've done together`:`Name`(title)/ `Date`(date,记一笔 = 今天,补一笔 = 选的日期)/ `Tags`(multi-select)/ `Comments`(rich text,餐厅评价 + 一句话点评,其它留空)。页面正文:地图链接(有的话)。
