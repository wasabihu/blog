---
title: "一行 Object(x) 如何穿透反序列化防线：复盘 seroval 补丁绕过漏洞（GHSA-pvcv-37fw-hmv7）"
description: "在 seroval 修复 GHSA-chjq-wh76-r4v4 的五天后，我们顺着补丁变体思路审计 AST 包装节点，发现 Boxed 节点借助 JavaScript Object(fn) === fn 的幂等透传语义，在 JSON 与 Binary 双反序列化器中均可绕过迭代器属性键校验。本文基于已公开通告与官方修复提交，完整拆解根因、修复补丁与可迁移的审计清单。"
pubDate: 2026-12-21
lang: zh
tags:
  - "Security"
  - "JavaScript"
  - "TypeScript"
  - "Deserialization"
  - "White-Box Audit"
  - "GHSA"
translationSlug: "seroval-boxed-node-bypass-ghsa-pvcv-37fw-hmv7-en"
featured: true
draft: false
crossPosts:
  - label: "掘金全文"
    url: "https://juejin.cn/post/7721566370794930195"
  - label: "X (@wasabi1029)"
    url: "https://x.com/wasabi1029/status/2134998985568124974"
  - label: "GHSA-pvcv-37fw-hmv7"
    url: "https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7"
  - label: "Fix Commit (1.8.6)"
    url: "https://github.com/lxsmnsyc/seroval/commit/154db55f58d337eb5de298ed819f8b0d9a84bc6b"
  - label: "Fix Commit (main / 1.9.0)"
    url: "https://github.com/lxsmnsyc/seroval/commit/8f1eb0b3e5b5f7a0584258ed7d70c906a6bc9d73"
---

> **披露说明**：本文所述漏洞已由维护者正式修复并公开披露（[`GHSA-pvcv-37fw-hmv7`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7)，发布于 `2026-12-06`，`CWE-20`，CVSS 3.1 `5.3 Medium`），受影响版本为 `seroval <= 1.8.5`，已于 `seroval@1.8.6`（JSON 解码器）及 `seroval@1.9.0`（含 Binary 解码器）完成修复。文中所有代码引用均取自公开提交与官方回归单测。

在安全审计中，有一类反复出现的现象：**一个安全补丁精准封住了“目标节点”，却忽略了同一协议里能原样透传该节点的“包装节点”**。

2026 年 12 月初，现代 JS/TS 富对象序列化引擎 [`lxsmnsyc/seroval`](https://github.com/lxsmnsyc/seroval)（广泛用于 SolidStart、TanStack Start 及 `@seroval/transport` 等跨端传输场景）刚刚发布 [`GHSA-chjq-wh76-r4v4`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-chjq-wh76-r4v4) 的修复补丁。五天后，我们在做补丁变体复核时发现，同一条安全不变量可以被一行看似无害的 `Object(deserialize(ctx, depth, node.f))` 直接穿透——而且不仅影响默认配置的 `fromJSON`、`fromCrossJSON` 与 `createCrossDeserializer`，还以几乎对称的形态存在于即将发布的 `1.9.0` 二进制流式反序列化器里。

通过 GitHub Private Vulnerability Reporting（PVR）私下上报后，维护者 Alexis H. Munsayac 在大约 **5 小时内**就完成了确认、发布 `seroval@1.8.6`、将修复同步合入 `main` 加固二进制解码器并公开了 [`GHSA-pvcv-37fw-hmv7`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7)。

这个漏洞代码极短、原理极清澈，非常适合拆成一篇“第一性原理”复盘：看清**外层节点校验、宿主语言宽容语义与双解码器漂移**三件事是如何撞在一起的。

![seroval Boxed 节点绕过迭代器键校验（GHSA-pvcv-37fw-hmv7）与修复对比图](/blog/images/seroval-boxed-bypass-zh.svg)

---

## 一、前情回顾：`GHSA-chjq-wh76-r4v4` 原本想守住哪条边界？

普通的 `JSON.stringify` / `JSON.parse` 只能表示字符串、数字、布尔、数组和纯对象；而 `seroval` 需要跨网络还原 `Date`、`Map`、`Set`、`BigInt`、循环引用、装箱原始值、Promise 以及自定义同步/异步迭代器（`Symbol.iterator` / `Symbol.asyncIterator`）。

为此，`seroval` 把 JS 运行时值编码成带类型标签（`SerovalNodeType`）与引用编号的 AST JSON。反序列化一个自定义迭代器对象时，协议里存在 `IteratorFactoryInstance` 和 `AsyncIteratorFactoryInstance` 两种特殊节点——它们是整个 JSON 反序列化器里**极少数会解码出可执行 JavaScript 函数（`typeof v === 'function'`）的节点**。

问题在于：如果不可信输入伪造 AST，把这两个节点挂到普通对象的**任意字符串属性名**下，就会产生两个直接后果：

1. **永不落定的 `thenable` 拒绝服务（DoS）**：把迭代器工厂函数挂在 `"then"` 键上。根据 JavaScript Promise/A+ 规范，只要一个对象拥有函数类型的 `.then` 属性，它就会被 `await` 和 `async` 函数的 `return` 视为 thenable 并自动调用 `obj.then(resolve, reject)`。但迭代器工厂函数根本不会调用传进来的 `resolve` 或 `reject`——结果调用方永远挂起，并持续占用异步任务与闭包内存。
2. **运行时类型混淆**：把函数挂在 `toJSON`、`toString`、`hasOwnProperty` 等常用协议方法键上，误导下游按方法存在性做类型判断或再次序列化的逻辑。

2026 年 12 月 1 日，维护者在 [`5dd6b49`](https://github.com/lxsmnsyc/seroval/commit/5dd6b493d48c99f54843f83e902ae342ccad2c5d)（`seroval@1.8.3`）中新增了 `validatePropertyValue` 守卫函数，收紧对象属性赋值路径：

```ts
// packages/seroval/src/core/context/deserializer.ts (5dd6b49)
const SYM_NONE = Symbol();

function validatePropertyValue(key: symbol, value: SerovalNode): void {
  // An iterator factory instance decodes to a function. The parser writes it
  // only under its own well-known symbol, so any other key is forged input.
  // Under a key such as `then` it would make the object a thenable.
  if (
    (value.t === SerovalNodeType.IteratorFactoryInstance && key !== SYM_ITERATOR) ||
    (value.t === SerovalNodeType.AsyncIteratorFactoryInstance && key !== SYM_ASYNC_ITERATOR)
  ) {
    throw new SerovalMalformedNodeError(value);
  }
}
```

而在当时正在开发中的 Binary 反序列化器（`packages/seroval/src/binary/deserializer.ts`）里，`deserializeObjectAssign` 也加入了对应的标签校验：

```ts
// packages/seroval/src/binary/deserializer.ts (修复前)
const valueType = ctx.refs.types.get(value);
if (
  (valueType === SerovalBinaryType.Iterator && getRefSync(ctx, key) !== SYM_ITERATOR) ||
  (valueType === SerovalBinaryType.AsyncIterator && getRefSync(ctx, key) !== SYM_ASYNC_ITERATOR)
) {
  throw new SerovalMalformedBinaryTypeError(SerovalBinaryType.ObjectAssign);
}
```

单独看这两段代码，逻辑似乎天衣无缝：**只要不是 `Symbol.iterator` 或 `Symbol.asyncIterator`，就不允许放行迭代器节点**。

---

## 二、断裂点：`Boxed` 包装节点与 `Object(fn) === fn` 的语义错位

当我们做补丁变体复核时，问的第一个问题是：

> **`validatePropertyValue` 检查的是外层 AST 节点的 `value.t`（以及 Binary 侧引用表里记录的 `ctx.refs.types.get(value)`），而不是最终赋给属性的实际运行时值。那协议里有没有其他节点类型，标签不是 `IteratorFactoryInstance`，解码后却能把里面的函数原样吐出来？**

顺着 `packages/seroval/src/core/context/deserializer.ts` 的 `switch (node.t)` 往下逐个排查，很快停在了第 578 行的 `deserializeBoxed`：

```ts
// packages/seroval/src/core/context/deserializer.ts (seroval@1.8.5)
function deserializeBoxed(
  ctx: DeserializerContext,
  depth: number,
  node: SerovalBoxedNode,
): unknown {
  return assignIndexedValue(ctx, node.i, Object(deserialize(ctx, depth, node.f)));
}
```

再顺手打开同仓 `main` 分支的二进制解码器 `packages/seroval/src/binary/deserializer.ts`，第 1138 行几乎一字不差：

```ts
// packages/seroval/src/binary/deserializer.ts (1.9.0 修复前)
function deserializeBoxed(ctx: DeserializerContext) {
  const id = deserializeId(ctx, SerovalBinaryType.Boxed);
  const value = deserializeUint(ctx);
  trackChild(ctx, id, value);
  upsert(ctx, id, Object(getRefSync(ctx, value)));
}
```

这里隐藏着一个极其经典的 **“开发者直觉 vs. 语言规范”错位**：

- **开发者的隐式假设**：`Boxed` 节点在正常序列化器里只会包裹原始值（`Object(true)`、`Object(42)`、`Object("hello")`、`Object(1n)`），调用 `Object(...)` 得到的自然是一个装箱对象。
- **ECMAScript 规范的真实行为（`Object([value])` / `ToObject`）**：对原始值调用 `Object(x)` 会创建新的包装对象；但当参数本身已经是 Object 时——**在 JavaScript 中，函数（`typeof fn === 'function'`）同样属于 Object**——`Object(fn)` 不会做任何包装或报错，而是**静默地原样返回 `fn` 本身**：

```js
const fn = function () {};
Object(fn) === fn;        // true
typeof Object(fn);        // "function"
```

于是，整个绕过链条变得异常简洁，在**零插件、默认配置**下即可同时击穿全部主要入口：

### 1. JSON 路径（`fromJSON`）
1. 输入 AST 在普通对象的 `"then"`（或 `"toJSON"` / `"hasOwnProperty"`）属性位置上，不再直接放 `IteratorFactoryInstance`，而是包一层 `Boxed` 节点（`{ t: Boxed, i: id, f: IteratorFactoryInstance }`）；
2. `assignProperty` 调用 `validatePropertyValue(SYM_NONE, value)`，看到的 `value.t` 是 `SerovalNodeType.Boxed`，既不是 `IteratorFactoryInstance` 也不是 `AsyncIteratorFactoryInstance` → **放行**；
3. `deserializeBoxed` 递归解码 `node.f` 拿到迭代器工厂函数 `fn`，执行 `Object(fn)` → **原样返回 `fn`**；
4. 对象最终带着真实的 `obj.then === fn` 离开反序列化器。

### 2. Cross / 流式引用路径（`fromCrossJSON` & `createCrossDeserializer`）
更微妙的是，`deserializeBoxed` 还会通过 `assignIndexedValue(ctx, node.i, ...)` 把这个“漂白后”的函数写进共享引用表 `refs`。这意味着即便先在某个无害键（如 `"ok"`）下解码 `Boxed(id=900, IteratorFactoryInstance)`，后续任意位置再通过 `IndexedValue(900)` 引用它挂到 `"then"` 上，同样会绕过外层节点标签检查。

### 3. 二进制解码路径（`1.9.0` 预发布分支的 `binary/deserializer.ts`）
在二进制流中：
1. 先声明一个 `Iterator` 节点（例如 `id = 1`，`refs.types.get(1) === SerovalBinaryType.Iterator`）；
2. 再声明一个 `Boxed` 节点（`id = 4`）指向 `value = 1`：`deserializeBoxed` 将 `refs.types.set(4, SerovalBinaryType.Boxed)`，并用 `Object(getRefSync(ctx, 1))` 把原函数原封不动存进 `id = 4`；
3. 最后执行 `ObjectAssign(object, "then", 4)`：`deserializeObjectAssign` 查表 `ctx.refs.types.get(4)` 得到的是 `SerovalBinaryType.Boxed`（类型码 `22`），与 `Iterator` 不匹配 → **放行**！

> **影响边界的准确校准**：与官方通告一致，该漏洞**不会**执行攻击者自定义的任意 JavaScript 代码（`RCE`）——挂上去的函数只返回针对发送方数据的迭代器，不执行任意语句。其真实安全影响集中在 **DoS（`await` 永不落定与内存驻留）** 以及 **`toJSON` / `toString` / `hasOwnProperty` 等方法位覆盖导致的运行时类型混淆**，因此官方 CVSS 3.1 定级为 `5.3 Medium`（`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L`）。在安全报告中准确克制地界定影响上限，往往比夸大成“疑似 RCE”更能帮维护者快速完成研判与修复。

---

## 三、官方修复补丁与回归防线剖析

维护者选择了最干净的 **Fail-Closed 运行时类型白名单** 修复策略，直接把 `Boxed` 节点的真实不变量显式写进了两套解码器。

### 1. JSON 反序列化器修复（[`154db55`](https://github.com/lxsmnsyc/seroval/commit/154db55f58d337eb5de298ed819f8b0d9a84bc6b) / `seroval@1.8.6`）

```ts
// packages/seroval/src/core/context/deserializer.ts
function deserializeBoxed(
  ctx: DeserializerContext,
  depth: number,
  node: SerovalBoxedNode,
): unknown {
  const value = deserialize(ctx, depth, node.f);
  // The parser boxes only these primitives. Object() returns any other
  // object or function unchanged, which would skip the property checks.
  switch (typeof value) {
    case 'boolean':
    case 'number':
    case 'string':
    case 'bigint':
      return assignIndexedValue(ctx, node.i, Object(value));
    default:
      throw new SerovalMalformedNodeError(
        node.f,
        'a boxed value must wrap a boolean, number, string or bigint',
      );
  }
}
```

### 2. Binary 反序列化器与协议规范同步收口（[`8f1eb0b`](https://github.com/lxsmnsyc/seroval/commit/8f1eb0b3e5b5f7a0584258ed7d70c906a6bc9d73) / `seroval@1.9.0`）

```ts
// packages/seroval/src/binary/deserializer.ts
function deserializeBoxed(ctx: DeserializerContext) {
  const id = deserializeId(ctx, SerovalBinaryType.Boxed);
  const value = deserializeUint(ctx);
  trackChild(ctx, id, value);
  const resolved = getRefSync(ctx, value);
  // The serializer boxes only these primitives. Object() returns any other
  // object or function unchanged, which would skip the ObjectAssign checks.
  switch (typeof resolved) {
    case 'boolean':
    case 'number':
    case 'string':
    case 'bigint':
      upsert(ctx, id, Object(resolved));
      break;
    default:
      throw new SerovalMalformedBinaryTypeError(SerovalBinaryType.Boxed);
  }
}
```

同时，维护者把这条约束补进了二进制协议规范文档 `website/src/content/docs/binary-format.md`（Type `22` `Boxed` 小节）：

> **Rules:** `value` refers to a boolean, number, string or bigint. The decoder rejects any other value, because `Object()` returns an object or function unchanged.

### 3. 确定性红→绿灯回归测试矩阵

与补丁一并合入的还有 `packages/seroval/test/boxed-validation.test.ts`（129 行）和 `packages/seroval/test/binary/hardening.test.ts`（+32 行），覆盖了完整的防御性验证矩阵：

| 回归用例维度 | 覆盖入口 | 预期行为（修复后） |
|---|---|---|
| **正常控制组** | `Object(true)` / `false` / `42` / `NaN` / `'hello'` / `123n` 经 `fromJSON` & `fromCrossJSON` | 往返 `valueOf()` 严格保持原值，零功能回退 |
| **直接绕过拦截** | `Boxed(IteratorFactoryInstance)` 与 `Boxed(AsyncIteratorFactoryInstance)` 置于 `"then"` 下 | 抛出 `SerovalDeserializationError`（`cause` 为 `SerovalMalformedNodeError`） |
| **跨引用双跳拦截** | `ok: Boxed(900, Iterator)` + `then: IndexedValue(900)` 经 `fromCrossJSON` & `createCrossDeserializer` | 全部拒绝并抛 `SerovalMalformedNodeError` |
| **类型混淆键位拦截** | `Boxed(Iterator)` 置于 `"toJSON"` 与 `"hasOwnProperty"` 下 | 全部拒绝 |
| **非原始对象拦截** | `Boxed({ nested: 1 })`（纯对象而非函数） | 同样拒绝，从源头封死其他非原始值包装变体 |
| **Binary 流式拦截** | `iteratorNode(1, 0)` → `boxedNode(4, 1)` → `objectAssign(2, "then", 4)` 与 `boxedNode(1, objectNode)` | Promise 状态为 `rejected` 且首个错误为 `SerovalMalformedBinaryTypeError` |

---

## 四、给工程团队与审计者的 4 条可迁移复盘结论

哪怕你的项目没有使用 `seroval`，只要你在维护自定义序列化/反序列化层、RPC/MCP 结构化协议、跨端框架数据通道或安全补丁，这次复盘都能直接沉淀成 4 条可执行的检查规则：

### 1. 读懂一个安全补丁后，顺手枚举全部「透明包装与别名节点」
凡是遇到“禁止 AST 节点 `X` 出现在位置 `Y`”的防护逻辑，**不要只盯着 `X` 本身**。立刻列出该协议所有节点类型，逐个核查：
- 有没有像 `Boxed`、`Wrapper`、`Tagged`、`Nullable`、`Lazy` 这样的包装节点，解码完内层后不校验运行时类型就直接返回？
- 有没有像 `IndexedValue`、`Ref`、`Pointer`、`Alias` 这样的引用表节点，允许先把受限对象存进表里、再换一层标签取出来绕过表层检查？

### 2. 永远怀疑宿主语言里的「宽容/幂等构造器」
静态扫描工具看到 `Object(x)` 时，很容易默认它返回的是安全包装对象，根本感知不到 JS 规范里 `Object(fn) === fn` 的隐式透传。同类容易制造“我以为它做了转换/隔离，其实它原样放行了”的宿主语义还包括：
- `Promise.resolve(thenable)` 会直接采纳并展开传入的 thenable；
- `Array.from(obj)` 对带 `length` 或自定义迭代器的伪数组行为宽容；
- 各类 `new Foo(x)` / `reviver` / 自定义反序列化钩子在遇到意外运行时类型时静默回退而非 Fail-Closed 抛错。

**铁律**：信任边界上的类型校验必须针对**解码后的真实运行时值**做白名单校验，或者把类型不变量写进“产生该值的构造节点本身”，不能只靠外层标签猜内层是什么。

### 3. 多格式/多实现并存时，修一处必扫全部兄弟解码器
现代协议库经常同时维护同步 JSON 解码、流式 Cross 解码、Binary 二进制解码甚至多语言 SDK（TS + Rust/Python）。安全修复最容易在“修了老路径、漏了新分支里的二进制解码器”处留下二次漏洞。此次 `seroval` 维护者在发完 `1.8.6` 的几分钟后就把 `main` 上的 `binary/deserializer.ts` 和协议文档同步封死，是最值得借鉴的工程习惯。

### 4. 把不变量写进协议文档与零成本 CI 单测
真正让一个漏洞永不复发的，不是口头约定，而是两样东西同时落地：
- **协议规范显式声明前置条件**（如 `binary-format.md` 明确规定 `Boxed` 只接受 4 种原始值）；
- **CI 中同时固化“正常控制组 + 畸形边界组”的确定性单测**，保证后续重构如果有人不小心把 `switch (typeof value)` 简化回一行 `Object(...)`，测试立刻变红拦停合并。

---

## 五、公开披露时间线

- **2026-12-01**：维护者发布 `seroval@1.8.3`（[`5dd6b49`](https://github.com/lxsmnsyc/seroval/commit/5dd6b493d48c99f54843f83e902ae342ccad2c5d)）与 [`GHSA-chjq-wh76-r4v4`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-chjq-wh76-r4v4)，禁止迭代器节点出现在非迭代器 Symbol 键下。
- **2026-12-06 05:42 UTC**：通过 GitHub Private Vulnerability Reporting（PVR）私下提交 `Boxed` 节点绕过报告及本地复现与最小补丁建议。
- **2026-12-06 10:45–10:51 UTC**：维护者确认漏洞，在 `release/1.8.x` 提交修复 [`154db55`](https://github.com/lxsmnsyc/seroval/commit/154db55f58d337eb5de298ed819f8b0d9a84bc6b) 发布 `seroval@1.8.6`，并经 PR `#380`（[`8f1eb0b`](https://github.com/lxsmnsyc/seroval/commit/8f1eb0b3e5b5f7a0584258ed7d70c906a6bc9d73)）同步加固 `main` 分支的 JSON 与 Binary 双解码器、规范文档及回归测试。
- **2026-12-06 11:02 UTC**：官方公开发布 [`GHSA-pvcv-37fw-hmv7`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7)（署名 `wasabihu`）。
- **2026-12-08**：包含完整二进制解码器加固的 `seroval@1.9.0` 正式发布。

---

## 如果你的项目也在维护自定义序列化、RPC 或 AI Agent 协议边界

如果你正在维护 TypeScript/Rust 序列化层、全栈框架数据通道、MCP Server 或本地 AI 工具，希望在上线前做一次 **100% 异步书面、零会议打扰** 的白盒安全摸底，并把高危边界直接固化为确定性 CI 回归测试：

- **免费开源安全义诊（`¥0`，每周 1–2 席）**：面向 OSI 开源协议仓库，由维护者发起，离线源码审计，真实缺陷一律仅通过 GitHub PVR 私下披露。[了解义诊条件 →](/blog/zh/audit/#oss-clinic)
- **低门槛首单摸底与按月异步安全守卫**：48 小时聚焦核心攻击面交付可合并补丁与 CI 护栏。[查看完整中文方案 →](/blog/zh/audit/) · [English Page →](/blog/audit/)
