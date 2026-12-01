# 许可与第三方说明

## 版权

Copyright (C) 2026 Lu-Mine <https://github.com/Lu-Mine>

## 代码许可

本仓库的全部源代码以 **GNU Affero General
Public License version 3（AGPL-3.0-only）** 发布，许可全文见 [LICENSE](LICENSE)。

这意味着你可以自由运行、修改和再分发本程序；但如果你修改了它，并让他人通过
网络与你的版本交互，你必须向他们提供修改后的完整对应源代码（AGPL-3.0 §13）。

本站页脚的 GitHub 链接指向本仓库，这就是 §13 要求的源码获取方式。自建部署时
请保留该链接或提供等效的源码获取入口。

## 第三方依赖

| 组件 | 许可 |
|---|---|
| better-sqlite3 | MIT |
| ws | MIT |
| opencc-js | MIT AND Apache-2.0 |
| lucide-static | ISC |
| @lumetry/tokens | MIT |
| @lumetry/motion-core | MIT |

以上均为宽松许可，与 AGPL-3.0 兼容。`public/icons.svg` 由
`scripts/build-icons.js` 从 lucide-static 生成，属其衍生作品，继续保留 ISC 许可；
`public/vendor/lumetry/` 由 `scripts/sync-lumetry.js` 从 `@lumetry/tokens` 与 `@lumetry/motion-core` 同步，继续保留 MIT 许可。
