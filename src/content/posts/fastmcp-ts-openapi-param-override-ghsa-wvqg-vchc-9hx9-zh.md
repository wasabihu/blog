---
title: "无参数接口反倒能改写鉴权头？拆解 fastmcp-ts 的 OpenAPI 漏洞"
description: "OpenAPI 里零参数的健康检查接口，怎么反倒让 MCP 调用方改写了服务端预置的鉴权头和 Cookie？复盘 @prefecthq/fastmcp-ts（GHSA-wvqg-vchc-9hx9）三处源码根因、1.20.1 修复思路与三项防御清单。"
pubDate: 2026-12-25
lang: zh
translationSlug: "fastmcp-ts-openapi-param-override-ghsa-wvqg-vchc-9hx9-en"
tags:
  - "Security"
  - "MCP"
  - "TypeScript"
  - "OpenAPI"
  - "White-Box Audit"
  - "GHSA"
featured: true
draft: false
crossPosts:
  - label: "GHSA-wvqg-vchc-9hx9"
    url: "https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-wvqg-vchc-9hx9"
  - label: "Fix PR #7633"
    url: "https://github.com/PrefectHQ/fastmcp/pull/7633"
  - label: "Fix Commit (1.20.1)"
    url: "https://github.com/PrefectHQ/fastmcp/commit/063d3d4c0b6a7b3ec44ebca5fc3fb218b95833bc"
---

假设你用 OpenAPI 自动生成了一组 MCP 工具给大模型调用，里面有一个最无害的只读接口 `GET /status`：没有路径参数，没有查询参数，没有请求头，也没有请求体。你在服务端 HTTP 客户端上把上游 API 的 `Authorization` 令牌和租户 `Cookie` 写死，心想这个工具除了原样发个心跳请求，调用方根本拧不动任何开关。

但在 `@prefecthq/fastmcp-ts` `1.20.0` 及之前版本里，只要调用方往这个“零参数”工具里传一个 `{ "authorization__header": "Bearer other" }`，适配器就会老老实实把你服务端配好的 `Authorization` 头给顶掉，甚至顺手塞进 OpenAPI 里压根没声明过的 Cookie、查询参数和 JSON 请求体。

这还不只是零参数接口这一处问题。顺着代码往下看，查询参数展开和 Cookie 合并两处也藏着同类疏漏。三件事合在一起，就是 2026 年 12 月 22 日公开的 [`GHSA-wvqg-vchc-9hx9`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-wvqg-vchc-9hx9)（Medium），官方已经在 `@prefecthq/fastmcp-ts@1.20.1`（[PR #7633](https://github.com/PrefectHQ/fastmcp/pull/7633)）里全部修掉。

如果你也在写 OpenAPI 转 MCP 工具、Agent 的 HTTP 桥接层，或者自己维护 API 网关适配器，这三个坑很值得顺手排查一遍。它们平时单测全绿，只有遇到非预期输入时才会悄悄失守。

---

## 线索怎么冒出来的：同仓双语言的补丁漂移

故事的起点其实在 Python 侧。

2026 年 12 月 12 日和 15 日，`PrefectHQ/fastmcp` 连续发了两份针对 Python 版 OpenAPI 适配器的公开安全公告：

- [`GHSA-6gh9-rqmj-453h`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-6gh9-rqmj-453h)：给字符串类型的查询参数传一个 JSON 对象，适配器把它展开成了额外的查询参数和 Cookie；
- [`GHSA-39xr-fv37-m88f`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-39xr-fv37-m88f)：借助 OpenAPI 对象参数展开，MCP 客户端可以顶掉服务端固定在 HTTP 客户端上的租户或其他关键参数。

但凡一个开源仓库同时维护两套语言实现（这里是 Python 主实现 + `ts/` 目录下的 TypeScript 移植包 `@prefecthq/fastmcp-ts`），看到主语言刚连修两条参数边界漏洞，顺手就该问一句：**旁边的 TypeScript 版本同步修了吗？**

翻开 `ts/src/server/openapi/director.ts` 和 `execute.ts` 一看，不仅 Python 侧刚堵上的对象展开问题还在，TypeScript 侧还多出了一道独有的“空映射表回退”陷阱。

---

## 一、一个空对象 `{}`，同时代表了两件相反的事

为了把一个 REST 接口变成大模型能调用的 MCP 工具，`createOpenAPIServer` 需要做一次“压平再还原”：

1. **压平**：把 OpenAPI 里的 `path`、`query`、`header`、`cookie` 和 `body` 字段合并成一个扁平的 JSON 参数表交给模型；如果不同位置撞了名字，就加 `__query`、`__header` 这样的后缀区分，同时把映射关系提前存进 `route.parameterMap`。
2. **还原**：收到模型发来的 `tools/call` 参数后，`director.ts` 里的 `unflattenArguments` 对照 `route.parameterMap`，把每个字段放回原本的位置。

听起来很合理，但修复前 `unflattenArguments` 的第一行判断长这样：

```ts
// ts/src/server/openapi/director.ts（1.20.0 修复前）
if (Object.keys(route.parameterMap).length > 0) {
  for (const [argName, value] of Object.entries(flatArgs)) {
    if (value === undefined) continue
    const mapping = route.parameterMap[argName]
    if (mapping === undefined) {
      warn(`Argument '${argName}' not found in parameter map ...`, logger)
      continue
    }
    // ...按白名单分发到对应位置
  }
} else {
  // Fallback when pre-calculation failed: suffix parsing, then declared
  // parameter locations, else body.
  const paramLocations = new Map(route.parameters.map((p) => [p.name, p.location]))

  for (const [argName, value] of Object.entries(flatArgs)) {
    if (value === null || value === undefined) continue

    const suffixIdx = argName.lastIndexOf('__')
    if (suffixIdx !== -1) {
      const baseName = argName.slice(0, suffixIdx)
      const location = argName.slice(suffixIdx + 2)
      if (location in buckets && location !== 'body') {
        buckets[location][baseName] = value
        continue
      }
    }

    const location = paramLocations.get(argName)
    if (location !== undefined) {
      buckets[location][argName] = value
    } else {
      bodyProps[argName] = value
    }
  }
}
```

这段代码的初衷很好理解：万一有人不是走解析器、而是手工拼了一个 `HTTPRoute` 对象，忘了预先算 `parameterMap`，代码留了一条兜底路径，靠 `__header` / `__cookie` / `__query` 后缀猜参数位置，剩下的全塞进 `bodyProps`。

问题出在判断条件 `Object.keys(route.parameterMap).length > 0` 上。

在绝大多数带参数的接口里，`parameterMap` 至少有 1 个键，测试时永远走 `if` 分支，一切严丝合缝。**唯独遇到一个没有任何参数、也没有请求体的合法接口（比如 `GET /status`）时，解析器辛辛苦苦算出来的正确结果恰好就是 `{}`。**

于是，“合法地什么参数都不接受”和“忘了预计算映射表”两个完全相反的状态，都在 `length === 0` 上撞成了同一件事。`GET /status` 悄无声息地掉进了完全不设防的 `else` 分支：

- 传 `authorization__header: "Bearer other"` → 按后缀拆出 `location = "header"`、`baseName = "authorization"`，塞进 `headerParams`；
- 传 `account__cookie: "other"` → 塞进 `cookieParams`；
- 传 `page__query: "2"` → 塞进 `queryParams`；
- 传 `note: "text"` → 没有后缀也没在声明表里，直接塞进 `bodyProps` 变成 JSON 请求体。

再往后走到 `execute.ts` 合并请求头时，框架按 `[client.headers, authHeaders, directed.headers]` 的顺序逐个覆盖写入。来自工具参数的 `directed.headers` 排在最后，于是调用方传进来的 `authorization__header` 直接盖掉了服务端在 `client.auth` 或 `client.headers` 里配好的上游凭据。

顺带一提，即便在走 `if` 分支的正常接口里，旧代码用的是 `route.parameterMap[argName]`，如果调用方传 `toString` 或 `constructor` 这类原型链上的键名，也可能撞到继承属性而不是真正的自有参数。

---

## 二、给字符串参数传一个对象，怎么就把兄弟参数盖掉了

第二个问题发生在带查询参数的接口里。

OpenAPI 默认给查询参数用的序列化规则是 `style: "form"`、`explode: true`。如果接口声明了一个对象类型的查询参数 `options`，调用方传 `{ options: { sort: "asc", page: 2 } }`，适配器会把它“拍平”展开到 URL 顶层，拼出 `?sort=asc&page=2`。

看一眼修复前 `director.ts` 里 `serializeQueryParams` 的写法：

```ts
// ts/src/server/openapi/director.ts（1.20.0 修复前）
if (isPlainObject(value)) {
  if (Object.keys(value).length === 0) continue
  if (explode) {
    for (const [propKey, propValue] of Object.entries(value)) {
      const propertyName =
        style === 'deepObject'
          ? `${key}[${queryScalarToStr(propKey)}]`
          : queryScalarToStr(propKey)
      serialized[propertyName] = queryScalarToStr(propValue)
    }
  }
  // ...
}
```

这套规则本身没毛病，但这段代码漏了两道关键检查：

1. **只看运行期值，不看 Schema 允不允许传对象**。假设接口明明只声明了两个字符串查询参数 `region` 和 `label`（都是 `type: "string"`）。`unflattenArguments` 只管按名字把参数放进 `queryParams`，根本不查这个参数能不能接收对象；下游 `serializeQueryParams` 看到 `isPlainObject(value)` 为真，照样直接展开。于是调用方传：
   ```json
   { "region": "eu", "label": { "region": "us" } }
   ```
   `label` 被展开成了顶层键 `region=us`，直接把同一次请求里原本的 `region=eu` 盖掉了。
2. **即便真的是合法的对象参数，也没查“键名归属”**。哪怕 `options` 的 Schema 确实是 `type: "object"`，旧代码做展开时直接写 `serialized[propertyName] = ...`，既不管 Schema 有没有标 `additionalProperties: false`，也不管展开出来的键名是不是跟同接口的兄弟查询参数撞名。很多 Web 框架还会忽略参数名大小写，或者把 `[region]`、`region[eq]` 归到 `region` 名下；再加上 `deepObject` 风格下 `filter: { region: "us" }` 与独立声明的 `filter[region]` 可能写到同一个键上，直接赋值很容易悄悄覆盖掉别的字段。

---

## 三、Cookie 的两行“老实代码”：分号注入 + 整头清空

第三个问题最隐蔽，因为两段代码分别躺在两个文件里，单独看都挺正常，连起来就出事了。

第一段在 `director.ts` 的 `buildRequest` 里：

```ts
// ts/src/server/openapi/director.ts（1.20.0 修复前）
const cookiePairs = Object.entries(cookieParams).map(
  ([key, value]) => `${key}=${queryScalarToStr(value)}`,
)
if (cookiePairs.length > 0) {
  headers.cookie = cookiePairs.join('; ')
}
```

这里直接把调用方传来的字符串拼进 `key=value`，没有按 RFC 6265 对分号 `;`、空格或逗号做百分号编码。如果接口只暴露了一个用来切皮肤的 Cookie 参数 `theme`，调用方传 `theme: "dark; account=other"`，发出去的请求头就变成了 `theme=dark; account=other`，凭空多捏出一条 `account` Cookie。

第二段在 `execute.ts` 的 `sendRequest` 里：

```ts
// ts/src/server/openapi/execute.ts（1.20.0 修复前）
const headers: Record<string, string> = {}
for (const source of [client.headers, authHeaders, directed.headers]) {
  for (const [name, value] of Object.entries(source)) {
    headers[name.toLowerCase()] = value
  }
}
```

看着非常简洁对吧？但假设服务端在 `client.headers` 里预置了 `Cookie: account=configured; theme=light`，只要当前接口声明了**任意一个** Cookie 参数，哪怕调用方规规矩矩只传 `theme: "dark"`，`directed.headers.cookie` 也会整条顶掉 `headers['cookie']`，服务端原本配好的 `account=configured` 就这样跟着蒸发了。

---

## 实事求是地看影响边界

跟官方公告的定级一致，这组漏洞是 **Medium**，不是远程代码执行，也不会直接把服务端的密钥回显给调用方：

- **真正能做到的事**：已经获得工具调用权的 MCP 客户端，可以覆写服务端作者在 `client.headers`、`client.auth` 上固定的上游凭据、租户标识、Cookie 或同请求中的兄弟查询参数，从而越过服务端的调用范围约束；
- **做不到的事**：请求仍然发往 OpenAPI 既定的上游主机和路径，调用方也读不到服务端原本配置的密钥明文。

另外有一条**官方公告里专门提醒的残余边界**非常值得记牢：如果这份 OpenAPI 文档**本身就显式声明了**和服务端预置同名的 `header` 或 `cookie` 参数（例如 OpenAPI 里自己写了个 `X-Tenant-Id` 请求头参数），那按照设计，调用方传参依然会覆盖同名预置值。敏感鉴权头和租户 Cookie 应该在生成 MCP 工具前就从对外暴露的 OpenAPI 规范里剔除，而不是指望运行时去猜哪些声明参数不该给模型用。

---

## 官方 `1.20.1` 是怎么彻底堵上的

维护者在 [PR #7633](https://github.com/PrefectHQ/fastmcp/pull/7633)（提交 [`063d3d4`](https://github.com/PrefectHQ/fastmcp/commit/063d3d4c0b6a7b3ec44ebca5fc3fb218b95833bc)）里没有打零散补丁，而是直接把“请求只能由已声明参数构造”这条原则写死了：

| 失守点 | `<= 1.20.0` 的行为 | `1.20.1` 的修复方式 |
|---|---|---|
| 空 `parameterMap` | 掉进 `__suffix` + 默认 `body` 宽容分支 | 显式区分零参数路由与手工路由，彻底删掉后缀猜测分支，查表改用 `Object.hasOwn` |
| 查询对象展开 | 不看 Schema，遇到对象就拍平写入 | 展开前校验 Schema 是否允许对象、是否允许未声明键、是否撞上兄弟参数基名，并拦截重复赋值 |
| Cookie 拼接 | 原始字符串拼接 `; ` | 对非 RFC 6265 `cookie-octet` 字符与 `%` 做百分号编码 |
| Cookie 合并 | `headers.cookie` 整段覆写 | 按 Cookie 名称合并，只替换同名项，保留服务端其余预置 Cookie |

贴两段补丁里写得特别干净的核心代码，感受一下“把边界说清楚”长什么样。

第一段是彻底消灭空映射表歧义的 `parameterMapOf`：

```ts
// ts/src/server/openapi/director.ts（1.20.1）
function parameterMapOf(route: HTTPRoute): Record<string, ParameterMapping> {
  if (Object.keys(route.parameterMap).length > 0) return route.parameterMap
  if (route.parameters.length === 0 && !route.requestBody) return {}
  const [, parameterMap] = combineSchemasAndMapParams({
    ...route,
    ...(route.requestBody ? { requestBody: structuredClone(route.requestBody) } : {}),
  })
  for (const { name, location } of route.parameters) {
    parameterMap[`${name}__${location}`] ??= { location, openapiName: name }
  }
  return parameterMap
}
```

你看，合法的零参数零请求体路由直接返回 `{}`，后续循环里 `Object.hasOwn(parameterMap, argName)` 必然为假，任何未声明参数一律告警丢弃；如果是手工构造且有参数的路由，则在深拷贝上重新跑一遍标准的 `combineSchemasAndMapParams`，再也不靠截取 `__` 后缀瞎猜。

第二段是 Cookie 的 RFC 6265 编码与按名合并：

```ts
// ts/src/server/openapi/director.ts（1.20.1）
function encodeCookie(value: string): string {
  return value.replace(/[^!#$&'()*+\-./0-9:<=>?@A-Z[\]^_`a-z{|}~]/gu, encodeURIComponent)
}

// ts/src/server/openapi/execute.ts（1.20.1）
function mergeCookies(configured: string, requested: string): string {
  const nameOf = (pair: string) => pair.split('=', 1)[0].trim()
  const names = new Set(requested.split(';').map(nameOf))
  const kept = configured.split(';').filter((pair) => pair.trim() && !names.has(nameOf(pair)))
  return [...kept.map((pair) => pair.trim()), requested].join('; ')
}
```

同样是十几行代码，修复后再往 `theme` 里塞 `dark; account=other`，发出的请求头会变成：

```text
Cookie: account=configured; theme=dark%3B%20account=other
```

服务端配好的 `account=configured` 纹丝不动，调用方传的分号被老实编码成了 `%3B`，一个值永远只待在自己的槽位里。此外，补丁还顺手在 `schemas.ts` 里补了 `Array.isArray(bodySchema.required)` 防护，并新增了 135 行的 [`request-ownership.test.ts`](https://github.com/PrefectHQ/fastmcp/blob/063d3d4c0b6a7b3ec44ebca5fc3fb218b95833bc/ts/tests/server/openapi/request-ownership.test.ts)，用本地内存桩 `fetch` 把上面每一种越界形态都钉进了单测。

---

## 自建 MCP / OpenAPI 适配器时，直接抄走这三项检查

就算你没用 `fastmcp-ts`，只要团队里在写 OpenAPI-to-Tools 生成器、Agent HTTP 插件或者统一 API 网关，下面三件事今天就能对照查一遍：

### 1. 永远别用 `length === 0` 或假值判断“有没有初始化”

凡是涉及白名单、权限表、参数映射表的代码，**“未初始化”和“合法为空”必须用不同类型表达**（比如 `undefined` vs `{}`，或者独立的布尔标志），不要拿 `Object.keys(map).length > 0` 去二选一。只要走到回退分支，默认策略也应该是拒绝或重建，而不是降级成字符串后缀解析。同时，查调用方传入的键名一律用 `Object.hasOwn` 或 `Map`，别用 `obj[userKey]` 直接碰原型链。

### 2. 把对象展开和 `Cookie` 合并当成独立的安全边界

- 任何 `explode` 展开都要先按 Schema 校验目标参数确实允许 `object`（包括穿过 `$ref` 和 `allOf`/`anyOf`/`oneOf` 组合，注意防循环引用），并检查 `additionalProperties: false` 与同路由其他查询参数的基名碰撞（把大小写和 `a[b]` 括号前缀归一化后再比对）。
- 合并上游 HTTP 头时，`Cookie` 不能像普通单值头一样整段覆盖；值拼接前必须按 RFC 6265 转义非 `cookie-octet` 字符。
- 在把 OpenAPI 规范喂给 MCP 生成器之前，先显式剥离 `Authorization`、租户头、内部 Session Cookie 等不该由模型触碰的声明参数。

### 3. 在 CI 里同时放一条轻量静态规则和一组离线桩 `fetch` 测试

如果你仓库里用 TypeScript 写这类适配器，可以在 CI 里加一条极短的 `ast-grep` 规则，先拦住“空映射表回退到 `__suffix` 解析”这种模式：

```yaml
id: openapi-empty-parammap-suffix-fallback
language: typescript
severity: warning
message: "避免用 Object.keys(parameterMap).length > 0 切入 __suffix 回退，请显式区分零参数路由与未初始化路由"
rule:
  all:
    - any:
        - kind: function_declaration
        - kind: method_definition
    - has:
        field: body
        all:
          - has:
              stopBy: end
              regex: "Object\\.keys\\([^)]*parameterMap\\)\\.length\\s*>\\s*0"
          - has:
              stopBy: end
              regex: "lastIndexOf\\(['\"]__['\"]\\)"
          - not:
              has:
                stopBy: end
                regex: "parameters\\.length\\s*===\\s*0"
```

规则之外，再配 5 条跑在本地内存 `fetch` 桩上的单元测试（耗时不到几十毫秒）：
1. 对零参数、无请求体接口传 `authorization__header` / `account__cookie` / `page__query` / 未知体字段，断言全部丢弃且服务端预置头不变；
2. 给 `type: "string"` 查询参数传对象，断言在发出请求前报错；
3. 给 `type: "object"` 查询参数传与兄弟参数同名（含大小写与 `[name]` 变体）或违反 `additionalProperties: false` 的键，断言拒绝；
4. 给 `Cookie` 参数传含 `; other=1` 的值，断言分号被编码为 `%3B`；
5. 当服务端已预设多条 `Cookie` 且调用方只传一个无关 `Cookie` 参数时，断言服务端其余 `Cookie` 完整保留。

最后附一条多语言仓库的小习惯：只要团队同时维护 Python、TypeScript、Go 或 Rust 的同类 SDK，安全修复 PR 合并前顺手加一个“兄弟语言目录核对”勾选框，就能提前挡掉一大半跨语言补丁漂移。

---

## 升级建议与公开时间线

- **如果你正在使用 `@prefecthq/fastmcp-ts <= 1.20.0`**：直接升级到 **`1.20.1` 或更高版本**。如果暂时无法升级，官方公告给出的临时缓解方式是用 `routeMaps` 先排除受影响的接口（无参数无请求体的接口，以及包含查询参数或 Cookie 参数的接口）。
- **公开时间线**：
  - `2026-12-12`：`PrefectHQ/fastmcp` 发布 Python 侧公告 [`GHSA-6gh9-rqmj-453h`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-6gh9-rqmj-453h)
  - `2026-12-15`：`PrefectHQ/fastmcp` 发布 Python 侧公告 [`GHSA-39xr-fv37-m88f`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-39xr-fv37-m88f)
  - `2026-12-22`：TypeScript 修复合入 [PR #7633](https://github.com/PrefectHQ/fastmcp/pull/7633)（[`063d3d4`](https://github.com/PrefectHQ/fastmcp/commit/063d3d4c0b6a7b3ec44ebca5fc3fb218b95833bc)），发布 `@prefecthq/fastmcp-ts@1.20.1` 并公开 [`GHSA-wvqg-vchc-9hx9`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-wvqg-vchc-9hx9)（Medium，`CWE-20` / `CWE-88` / `CWE-235` / `CWE-639`，报告署名 `wasabihu`）
