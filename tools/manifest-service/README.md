# MyLike 局域网清单服务（参考实现）

手机端「清单同步」的电脑端。放在同一 Wi-Fi 下的一台电脑上运行，手机启动时会自动发现它，并按清单版本决定要不要拉。

## 需要什么

- Python 3.9 或更新版本
- 桌面版 MyLike 导出的两个清单文件：`exports/likes.json`、`exports/favorites.json`（文件名和目录都能在 `config.json` 里改）

## 怎么跑

```sh
python manifest_service.py
# 或者指定端口
python manifest_service.py --port 8765
```

首次运行会在同目录生成 `config.json`，默认端口 8765，管理口令随机生成。

## 协议

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/discover` | 返回 `format: "mylike.discover"`、主机名、端口、账号信息，手机用它确认对面是这个服务 |
| GET | `/manifest.json` | 返回两类清单的条数与 sha256（`dataVersion` 由两个 sha256 拼成），手机据此判断要不要拉 |
| GET | `/export?source=likes` | 返回对应清单的原始 JSON，`source` 只能是 `likes` 或 `favorites` |
| POST | `/collect` | 请求电脑重新采集 |

`/export` 返回的内容就是桌面版导出的 JSON，手机端按 `library-format` 解析后镜像进本地库。

## 采集

这份实现不驱动桌面程序，也不访问抖音。`/collect` 只是执行 `config.json` 里的「采集命令」，由你自己写的脚本决定怎么把清单导出到 `exports/`。

默认**不允许手机触发采集**，需要在配置里打开 `允许手机触发采集`。开启后有冷却时长和每日上限：

- `采集冷却分钟`：默认 10，最小 60 秒
- `每日采集上限`：默认 100

## 配置

| 字段 | 说明 |
| --- | --- |
| `端口` | 监听端口，默认 8765 |
| `清单目录` | `likes.json` / `favorites.json` 所在目录 |
| `采集命令` | `/collect` 要执行的命令，留空表示不采集 |
| `允许手机触发采集` | 默认 `false` |
| `采集冷却分钟` / `每日采集上限` | 采集节流 |
| `管理口令` | 首次运行随机生成，仅本机管理用 |

配置里不含任何固定 IP 或绝对路径，全部相对于脚本所在目录。

## 安全说明

- 服务只监听局域网，手机与电脑需要同一个网段
- 手机端走的是 `http://`，Android 9 以后需要打开 `usesCleartextTraffic`（手机端已在 `app.json` 里配置）
- 只读清单文件，不写手机数据