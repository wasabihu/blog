---
title: "How One Line of Object(x) Bypassed a Deserializer Security Fix: Inside seroval GHSA-pvcv-37fw-hmv7"
description: "Five days after seroval shipped its fix for GHSA-chjq-wh76-r4v4, a patch-variant audit of AST wrapper nodes revealed that Boxed nodes could smuggle iterator functions past property key checks via JavaScript's Object(fn) === fn semantics in both JSON and binary decoders. A first-principles breakdown of the root cause, patches, and transferable audit takeaways."
pubDate: 2026-12-21
lang: en
tags:
  - "Security"
  - "JavaScript"
  - "TypeScript"
  - "Deserialization"
  - "White-Box Audit"
  - "GHSA"
translationSlug: "seroval-boxed-node-bypass-ghsa-pvcv-37fw-hmv7-zh"
featured: true
draft: false
crossPosts:
  - label: "X (@wasabi1029)"
    url: "https://x.com/wasabi1029/status/2134998985568124974"
  - label: "DEV.to"
    url: "https://dev.to/wasabi_hu_d2b4b4d9b9f6bda/how-one-line-of-objectx-bypassed-a-deserializer-security-fix-inside-seroval-ghsa-pvcv-37fw-hmv7-2oi1"
  - label: "GHSA-pvcv-37fw-hmv7"
    url: "https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7"
  - label: "Fix Commit (1.8.6)"
    url: "https://github.com/lxsmnsyc/seroval/commit/154db55f58d337eb5de298ed819f8b0d9a84bc6b"
  - label: "Fix Commit (main / 1.9.0)"
    url: "https://github.com/lxsmnsyc/seroval/commit/8f1eb0b3e5b5f7a0584258ed7d70c906a6bc9d73"
---

> **Disclosure Note**: This vulnerability has been patched and publicly disclosed as [`GHSA-pvcv-37fw-hmv7`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7) (published `2026-12-06`, `CWE-20`, CVSS 3.1 `5.3 Medium`). It affected `seroval <= 1.8.5` and was fixed in `seroval@1.8.6` (JSON deserializer) and `seroval@1.9.0` (including the binary deserializer). All code excerpts below come strictly from public commits and regression tests.

One pattern shows up repeatedly in security patch reviews: **a fix tightly blocks the dangerous node itself, while leaving behind an innocent-looking wrapper node in the same wire format that passes the value through untouched**.

In early December 2026, [`lxsmnsyc/seroval`](https://github.com/lxsmnsyc/seroval)—a rich JavaScript/TypeScript value serializer used across full-stack frameworks such as SolidStart, TanStack Start, and `@seroval/transport`—shipped a fix for [`GHSA-chjq-wh76-r4v4`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-chjq-wh76-r4v4). Five days later, while auditing sibling AST nodes around that patch, we found that a single line—`Object(deserialize(ctx, depth, node.f))`—bypassed the guard in default `fromJSON`, `fromCrossJSON`, and `createCrossDeserializer` calls, and appeared in near-identical form inside the upcoming `1.9.0` binary stream deserializer.

After reporting privately via GitHub Private Vulnerability Reporting (PVR), maintainer Alexis H. Munsayac confirmed the issue, released `seroval@1.8.6`, ported the hardening to `main` for both JSON and binary decoders, and published [`GHSA-pvcv-37fw-hmv7`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7)—all within roughly **five hours**.

The bug is tiny, clean, and worth studying from first principles: it sits right at the intersection of **outer-tag validation, permissive host-language semantics, and dual-decoder drift**.

![seroval Boxed Node Bypass (GHSA-pvcv-37fw-hmv7) Before and After Fix](/blog/images/seroval-boxed-bypass-en.svg)

---

## 1. Background: The Invariant `GHSA-chjq-wh76-r4v4` Tried to Enforce

Standard `JSON.stringify` / `JSON.parse` cannot represent `Date`, `Map`, `Set`, `BigInt`, cyclic references, boxed primitives, Promises, or custom iterables. `seroval` bridges that gap by encoding rich JS graphs into a tagged AST JSON (and, as of `1.9.0`, a compact binary format) with indexed reference tables.

To revive custom sync and async iterables (`Symbol.iterator` / `Symbol.asyncIterator`), the protocol includes two specialized node kinds—`IteratorFactoryInstance` and `AsyncIteratorFactoryInstance`—which are among the rare nodes in the deserializer that **decode directly into a callable JavaScript function (`typeof v === 'function'`)**.

If untrusted input places one of those nodes under an arbitrary string property key on a plain object, two concrete failures follow:

1. **Hanging-`await` Denial of Service (DoS)**: Placing the iterator factory under `"then"` turns the decoded object into a JavaScript thenable. Any caller that `await`s the decoded result—or returns it from an `async` function—triggers `obj.then(resolve, reject)`. Because the iterator factory never invokes `resolve` or `reject`, the Promise settles never, pinning its continuation and memory indefinitely.
2. **Runtime Type Confusion**: Placing a callable function under keys such as `toJSON`, `toString`, or `hasOwnProperty` misleads downstream serialization and runtime duck-typing checks.

On December 1, 2026, commit [`5dd6b49`](https://github.com/lxsmnsyc/seroval/commit/5dd6b493d48c99f54843f83e902ae342ccad2c5d) (`seroval@1.8.3`) added `validatePropertyValue` along the object property assignment path:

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

In parallel, the upcoming binary deserializer (`packages/seroval/src/binary/deserializer.ts`) added a matching check inside `deserializeObjectAssign`:

```ts
// packages/seroval/src/binary/deserializer.ts (pre-fix)
const valueType = ctx.refs.types.get(value);
if (
  (valueType === SerovalBinaryType.Iterator && getRefSync(ctx, key) !== SYM_ITERATOR) ||
  (valueType === SerovalBinaryType.AsyncIterator && getRefSync(ctx, key) !== SYM_ASYNC_ITERATOR)
) {
  throw new SerovalMalformedBinaryTypeError(SerovalBinaryType.ObjectAssign);
}
```

Read in isolation, both guards look airtight: an iterator node is rejected under every key except its matching well-known symbol.

---

## 2. The Seam: `Boxed` Nodes and ECMAScript's `Object(fn) === fn`

The first question in a patch-variant audit is straightforward:

> **Both `validatePropertyValue` and `deserializeObjectAssign` inspect the outer wire/AST tag (`value.t` or `ctx.refs.types.get(value)`), not the decoded runtime value. Does the protocol have any other node type whose outer tag is not `IteratorFactoryInstance`, yet returns an inner function untouched?**

Walking down the node handlers in `packages/seroval/src/core/context/deserializer.ts` quickly lands on `deserializeBoxed`:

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

Checking the sibling binary deserializer on `main` (`packages/seroval/src/binary/deserializer.ts`) reveals the exact mirror image:

```ts
// packages/seroval/src/binary/deserializer.ts (pre-1.9.0 fix)
function deserializeBoxed(ctx: DeserializerContext) {
  const id = deserializeId(ctx, SerovalBinaryType.Boxed);
  const value = deserializeUint(ctx);
  trackChild(ctx, id, value);
  upsert(ctx, id, Object(getRefSync(ctx, value)));
}
```

Here lies a textbook gap between **developer intuition and host-language specification**:

- **The implicit assumption**: A trusted serializer only emits `Boxed` nodes for boxed primitives (`Object(true)`, `Object(42)`, `Object("hello")`, `Object(1n)`), so `Object(...)` feels like it constructs a benign primitive wrapper.
- **What ECMAScript actually specifies (`Object([value])` / `ToObject`)**: Calling `Object(x)` boxes primitives into wrapper objects—but when `x` is already an Object (and **in JavaScript, every function is a callable Object**), `Object(fn)` does no boxing and throws no error. It silently returns the **exact same function reference**:

```js
const fn = function () {};
Object(fn) === fn;        // true
typeof Object(fn);        // "function"
```

That turns `Boxed` into a zero-option, default-config **tag-laundering wrapper** across every major entry point:

### 1. Direct JSON Path (`fromJSON`)
1. Under `"then"` (or `"toJSON"` / `"hasOwnProperty"`), untrusted input wraps an `IteratorFactoryInstance` or `AsyncIteratorFactoryInstance` inside a `Boxed` node (`{ t: Boxed, i: id, f: inner }`).
2. `assignProperty` calls `validatePropertyValue(SYM_NONE, value)`. Because `value.t === SerovalNodeType.Boxed`, the check **passes**.
3. `deserializeBoxed` decodes `node.f` into the iterator factory function `fn`, evaluates `Object(fn)`, and gets `fn` back verbatim.
4. The returned plain object now carries `obj.then === fn` with `typeof obj.then === 'function'`.

### 2. Cross-Reference Reuse (`fromCrossJSON` & `createCrossDeserializer`)
Because `deserializeBoxed` also registers the resulting value via `assignIndexedValue(ctx, node.i, ...)`, the laundered function enters the reference table under `id`. Even if `Boxed(id=900, IteratorFactoryInstance)` is first decoded under a harmless key such as `"ok"`, a later `IndexedValue(900)` node can attach that same function to `"then"` without tripping `validatePropertyValue`.

### 3. Binary Stream Path (pre-1.9.0 `binary/deserializer.ts`)
1. Declare an `Iterator` node (`id = 1`, recorded in `refs.types` as `SerovalBinaryType.Iterator`).
2. Declare a `Boxed` node (`id = 4`, referencing `1`): `refs.types.set(4, SerovalBinaryType.Boxed)` while `upsert(ctx, 4, Object(getRefSync(ctx, 1)))` stores the function verbatim.
3. Emit `ObjectAssign(object, "then", 4)`: `deserializeObjectAssign` checks `ctx.refs.types.get(4)`, sees `SerovalBinaryType.Boxed` (type `22`), and **allows the assignment**.

> **Calibrating real impact**: As documented in the official advisory, this vulnerability does **not** execute attacker-chosen JavaScript (no RCE)—the smuggled function only produces an iterator over sender-supplied data. Its concrete impact is **denial of service** (non-settling `await` pinning promises and memory) and **type confusion** via overwritten keys such as `toJSON`, `toString`, or `hasOwnProperty`, which aligns accurately with CVSS 3.1 `5.3 Medium` (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L`). Accurate severity scoping helps maintainers triage and ship fixes far faster than inflating a DoS/type-confusion bug into speculative RCE.

---

## 3. Anatomy of the Official Patches & Regression Suite

The maintainer resolved the root cause cleanly at the source with a **Fail-Closed runtime primitive allowlist** in both decoders.

### 1. JSON Deserializer Patch ([`154db55`](https://github.com/lxsmnsyc/seroval/commit/154db55f58d337eb5de298ed819f8b0d9a84bc6b) / `seroval@1.8.6`)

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

### 2. Binary Deserializer & Wire Spec Update ([`8f1eb0b`](https://github.com/lxsmnsyc/seroval/commit/8f1eb0b3e5b5f7a0584258ed7d70c906a6bc9d73) / `seroval@1.9.0`)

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

The wire specification in `website/src/content/docs/binary-format.md` (Type `22` `Boxed`) was updated in the same commit:

> **Rules:** `value` refers to a boolean, number, string or bigint. The decoder rejects any other value, because `Object()` returns an object or function unchanged.

### 3. Deterministic Pass/Fail Regression Matrix

Commit `8f1eb0b` also added `packages/seroval/test/boxed-validation.test.ts` (129 lines) and extended `packages/seroval/test/binary/hardening.test.ts` (+32 lines), locking down both the positive control group and every bypass shape:

| Regression Dimension | Covered Entry Points | Expected Outcome (Patched) |
|---|---|---|
| **Positive Control** | `Object(true)`, `false`, `42`, `NaN`, `'hello'`, `123n` via `fromJSON` & `fromCrossJSON` | Round-trips cleanly with exact `valueOf()` parity |
| **Direct Bypass** | `Boxed(IteratorFactoryInstance)` and `Boxed(AsyncIteratorFactoryInstance)` under `"then"` | Throws `SerovalDeserializationError` caused by `SerovalMalformedNodeError` |
| **Indexed Ref Hop** | `ok: Boxed(900, Iterator)` + `then: IndexedValue(900)` via `fromCrossJSON` & `createCrossDeserializer` | Rejected on all cross-mode entry points |
| **Type-Confusion Keys** | `Boxed(Iterator)` under `"toJSON"` and `"hasOwnProperty"` | Rejected deterministically |
| **Arbitrary Object Wrapping** | `Boxed({ nested: 1 })` (plain object, not just functions) | Rejected at `deserializeBoxed` before `Object()` runs |
| **Binary Stream Wire** | `iteratorNode(1, 0)` → `boxedNode(4, 1)` → `objectAssign(2, "then", 4)` and `boxedNode(1, objectNode)` | Promise rejects with `SerovalMalformedBinaryTypeError` |

---

## 4. Four Transferable Takeaways for Engineers and Auditors

Even if your codebase never touches `seroval`, this exact failure mode recurs wherever custom serialization, RPC codecs, framework flight protocols, or structured MCP payloads cross a trust boundary.

### 1. After Every Security Fix, Audit Every Transparent Wrapper and Alias Node
Whenever a patch says "forbid node kind `X` in slot `Y`," do not stop at `X`. Enumerate every node type in the grammar and ask:
- Which wrapper nodes (`Boxed`, `Wrapper`, `Tagged`, `Nullable`, `Lazy`) decode an inner node and return a value without re-validating its runtime type?
- Which reference-table nodes (`IndexedValue`, `Ref`, `Alias`) allow a value to be stored once and re-attached elsewhere under a different outer tag?

### 2. Distrust Permissive / Idempotent Host Constructors at Trust Boundaries
Static rules rarely flag `Object(x)` because it looks like a harmless coercion. Yet JavaScript (and many other languages) is full of permissive constructors that silently pass values through when given unexpected types: `Object(fn) === fn`, `Promise.resolve(thenable)`, `Array.from(arrayLike)`, or lenient revivers that swallow invalid shapes instead of failing closed.

**Rule of thumb**: Enforce security invariants on the **decoded runtime value** inside the node constructor itself—never rely solely on the outer wire tag to predict what an inner subtree will evaluate to.

### 3. When Multiple Decoders Coexist, Patch Every Sibling Implementation Together
Projects that maintain JSON, streaming cross-graph, and binary decoders (or multi-language SDKs) frequently fix a security bug on the stable codec while leaving the exact same assumption unguarded in a newer binary or streaming branch. Patching `release/1.8.x` and `main`'s `binary/deserializer.ts` in the same day—before `1.9.0` shipped—prevented a day-zero regression in the new binary format.

### 4. Encode Invariants into Both the Spec and Zero-Cost CI Tests
A bug stays fixed only when two artifacts ship together: an explicit invariant in the protocol spec (stating what `Boxed` may legally wrap) and a fast, deterministic CI test covering both valid round-trips and malformed bypass attempts so a future refactor can never silently simplify the `switch (typeof value)` back into a bare `Object(...)`.

---

## 5. Public Disclosure Timeline

- **2026-12-01**: Maintainer released `seroval@1.8.3` ([`5dd6b49`](https://github.com/lxsmnsyc/seroval/commit/5dd6b493d48c99f54843f83e902ae342ccad2c5d)) and published [`GHSA-chjq-wh76-r4v4`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-chjq-wh76-r4v4) blocking iterator nodes under non-iterator keys.
- **2026-12-06 05:42 UTC**: Private report submitted via GitHub Private Vulnerability Reporting (PVR) with local reproduction and minimal patch notes.
- **2026-12-06 10:45–10:51 UTC**: Maintainer confirmed the issue, shipped `seroval@1.8.6` ([`154db55`](https://github.com/lxsmnsyc/seroval/commit/154db55f58d337eb5de298ed819f8b0d9a84bc6b)), and merged PR `#380` ([`8f1eb0b`](https://github.com/lxsmnsyc/seroval/commit/8f1eb0b3e5b5f7a0584258ed7d70c906a6bc9d73)) hardening both JSON and binary deserializers, wire docs, and regression tests.
- **2026-12-06 11:02 UTC**: [`GHSA-pvcv-37fw-hmv7`](https://github.com/lxsmnsyc/seroval/security/advisories/GHSA-pvcv-37fw-hmv7) published publicly with reporter credit (`wasabihu`).
- **2026-12-08**: `seroval@1.9.0` shipped with the hardened binary deserializer.

---

## Shipping a Serializer, RPC Codec, or AI Agent Runtime?

If your team maintains TypeScript/Rust serialization layers, full-stack framework transports, MCP servers, or local AI workbenches and wants an independent, **100% async written** white-box review with zero meetings and deterministic CI regression guards:

- **Free Open-Source Security Clinic (`$0`, 1–2 slots/week)**: Maintainer-initiated offline white-box reviews for OSI-licensed repos; verified bugs are reported exclusively via GitHub PVR. [Apply for a Free OSS Slot →](/blog/audit/#oss-clinic)
- **First-Time Security Check & Monthly Async AppSec Guard**: Focused 48h surface checks with merge-ready patches and CI regression suites. [View All Plans →](/blog/audit/) · [中文长期合作页 →](/blog/zh/audit/)
