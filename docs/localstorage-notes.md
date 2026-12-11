# Chromium localStorage 读取笔记（学习用）

> 本文记录如何在本机离线读取 Chromium 内核浏览器（Chrome/Edge）的 localStorage 数据，
> 用于理解浏览器存储机制与扩展开发调试。**仅可在你自己拥有、有权访问的浏览器配置目录上使用。**

## 1. 存储位置

```
%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Local Storage\leveldb\
~/Library/Application Support/Google/Chrome/Default/Local Storage/leveldb/   (macOS)
~/.config/google-chrome/Default/Local Storage/leveldb/                        (Linux)
```

目录内是标准 **LevelDB**：`*.ldb`（SSTable）、`*.log`（预写日志）、`MANIFEST-*`、`CURRENT`、`LOCK`。

## 2. 关键坑点

### 2.1 文件被浏览器占用

浏览器运行时 `LOCK` 会持有文件。读取时用**共享读**方式打开即可（Windows 示例）：

```csharp
new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)
```

### 2.2 SSTable 块是 Snappy 压缩的

`*.ldb` 的 data block 类型字节为 `1`（Snappy）。需要实现/使用 Snappy 解码：

- 块结构：`varint32 shared_len | varint32 non_shared_len | varint32 value_len | key_delta | value`
- 同一 block 内 key 采用**前缀压缩**：`key = last_key[:shared_len] + key_delta`，
  每个 restart point 处 `shared_len = 0`。
- 块尾部：`uint32 restart[]` + `uint32 num_restarts`；块尾还有 5 字节 trailer（1 字节类型 + 4 字节 CRC32C）。
- 文件尾 48 字节为 footer：metaindex handle、index handle、填充、8 字节 magic `57fb808b247547db`。

本仓库附带可读实现：`scripts/read-chromium-localstorage.py`。

### 2.3 localStorage 值带 1 字节编码标记

这是最容易读错的地方：

| 首字节 | 含义 | 解码方式 |
|---|---|---|
| `0x00` | UTF-16LE | `value[1:].decode('utf-16-le')` |
| `0x01` | UTF-8 / ASCII | `value[1:].decode('utf-8')` |

> 直接把整个 value 当字符串解码，会把标记位、或相邻字节误当成内容，导致取到的 token 多/少一个字符。

## 3. Key 的格式

```
_<origin>\x00\x01<localStorageKey>
```

例如：`_https://web.yinchaoyongxian.com\x00\x01token`。

> 注意：直接解析 SSTable 时，还原出的 key 尾部还会带上 LevelDB 内部的 8 字节版本信息
> （sequence number + value type），表现为 key 末尾多出一小段二进制。按前缀
> （如 `_<origin>\x00\x01token`）匹配即可，不要做全等比较。

另有 `META:<origin>`、`ACCESS:<origin>`、`METAACCESS:<origin>` 等元数据项。

## 4. 命令行用法

```bash
python scripts/read-chromium-localstorage.py "<leveldb 目录路径>"
# 只看某个 origin
python scripts/read-chromium-localstorage.py "<leveldb 目录路径>" --origin web.yinchaoyongxian.com
# 导出 JSON
python scripts/read-chromium-localstorage.py "<leveldb 目录路径>" --json out.json
```

## 5. 更推荐的做法

扩展场景下**不要直接读 LevelDB**，而是用浏览器提供的 API：

- content script 里直接 `localStorage.getItem(key)`（自动处理编码标记）；
- 或在后台用 `chrome.scripting.executeScript` 注入读取。

本仓库 `content.js` 即采用该方式，避免重复造轮子。直接读 LevelDB 仅用于离线分析与学习。

## 6. 合规提醒

- 仅读取**你自己**的浏览器配置目录。
- 不要读取、导出或传播他人的凭据。
- 使用者自行承担全部使用责任。
