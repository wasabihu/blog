---
title: "How a Zero-Parameter OpenAPI Tool Overwrote Auth Headers in fastmcp-ts (GHSA-wvqg-vchc-9hx9)"
description: "An OpenAPI endpoint with zero declared parameters let MCP callers overwrite server-pinned auth headers and cookies in @prefecthq/fastmcp-ts <= 1.20.0. Inside all three bugs, the 1.20.1 fix, and three checks to copy."
pubDate: 2026-12-25
lang: en
translationSlug: "fastmcp-ts-openapi-param-override-ghsa-wvqg-vchc-9hx9-zh"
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

Picture the safest, dullest endpoint in any OpenAPI spec: `GET /status`. No path variables, no query string, no headers, no request body. You wire that spec into an OpenAPI-to-MCP adapter, pin your upstream `Authorization` token and tenant `Cookie` on the server's HTTP client, and assume the caller has zero knobs left to turn.

In `@prefecthq/fastmcp-ts` `1.20.0` and earlier, calling that exact zero-parameter tool with `{"authorization__header": "Bearer other"}` quietly replaced the server's own `Authorization` header. It also let the caller tack on undeclared cookies, query strings, or even a JSON body.

That empty-route surprise sat right next to two sibling bugs in query-object expansion and cookie handling. Together they were published on December 22, 2026 as [`GHSA-wvqg-vchc-9hx9`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-wvqg-vchc-9hx9) (Medium) and fixed in `@prefecthq/fastmcp-ts@1.20.1` ([PR #7633](https://github.com/PrefectHQ/fastmcp/pull/7633)).

If you build OpenAPI-to-MCP adapters, LLM tool bridges, or API request rewriters, these three bugs are worth walking through line by line. Every single one looks harmless in normal unit tests and only breaks when an untrusted caller pokes the seam.

---

## Where the Trail Started: Cross-Language Drift in One Monorepo

Between December 12 and December 15, 2026, `PrefectHQ/fastmcp` shipped two advisories for its Python OpenAPI adapter:

- [`GHSA-6gh9-rqmj-453h`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-6gh9-rqmj-453h): passing an object to a string query parameter expanded it into extra query and cookie parameters.
- [`GHSA-39xr-fv37-m88f`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-39xr-fv37-m88f): OpenAPI object parameters let an MCP client override tenant and other values pinned on the HTTP client.

Whenever a repository maintains two language ports side by side (here Python plus the TypeScript package under `ts/src/server/openapi/`), a fresh security fix in the primary language immediately raises one practical question: *did the sibling port get the same hardening?*

Reading `ts/src/server/openapi/director.ts` and `execute.ts` gave a quick answer. Not only were the query-object issues still live in TypeScript, the TypeScript request builder also carried its own empty-map fallback trap.

---

## 1. When `{}` Means Two Opposite Things

To expose a REST operation as an MCP tool, `createOpenAPIServer` flattens all OpenAPI inputs (`path`, `query`, `header`, `cookie`, and `body`) into one flat JSON schema for the model, recording where each flat argument belongs in a precomputed `route.parameterMap`. When two locations share a name, the mapper disambiguates them with suffixes like `id__query` or `id__header`.

At runtime, `unflattenArguments` in `director.ts` reverses that mapping. Before `1.20.1`, here is how it branched:

```ts
// ts/src/server/openapi/director.ts (<= 1.20.0)
if (Object.keys(route.parameterMap).length > 0) {
  for (const [argName, value] of Object.entries(flatArgs)) {
    if (value === undefined) continue
    const mapping = route.parameterMap[argName]
    if (mapping === undefined) {
      warn(`Argument '${argName}' not found in parameter map ...`, logger)
      continue
    }
    // ...route strictly via parameterMap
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

You can see why an engineer wrote that `else` branch: if someone constructs an `HTTPRoute` by hand in code without running the schema precomputation, falling back to `__header` / `__cookie` / `__query` suffix parsing keeps it working. And on every endpoint that declares at least one parameter (which is almost every endpoint people write tests for), `Object.keys(route.parameterMap).length > 0` is `true`, so the strict branch runs.

The flaw is state collapse. On a completely valid operation with **no parameters and no request body** (`GET /status`), the parser's finished `parameterMap` is legitimately `{}`. Its key count is `0`.

So "legally accepts nothing" collided with "forgot to precompute the map," silently dropping `GET /status` into the wide-open fallback:

- `authorization__header` matched `lastIndexOf('__')` and went straight into `headerParams.authorization`.
- `account__cookie` went into `cookieParams.account`.
- `page__query` went into `queryParams.page`.
- Any unsuffixed argument landed in `bodyProps`, attaching a JSON body to an endpoint that declared none.

Downstream in `execute.ts`, headers were merged in the order `[client.headers, authHeaders, directed.headers]`. Because tool-derived headers ran last, `authorization__header` overwrote whatever token the server operator had configured in `client.auth` or `client.headers`.

One subtle bonus on the strict branch too: `route.parameterMap[argName]` walked the prototype chain, so inherited keys like `toString` or `constructor` needed `Object.hasOwn` to stay out of reach.

---

## 2. Query-Object Expansion Without Ownership Checks

OpenAPI's default query serialization (`style: "form"`, `explode: true`) flattens an object argument like `options: { sort: "asc", page: 2 }` into top-level query parameters (`?sort=asc&page=2`).

Here is what `serializeQueryParams` in `director.ts` did before `1.20.1`:

```ts
// ts/src/server/openapi/director.ts (<= 1.20.0)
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

That loop missed two checks:

1. **Runtime type instead of declared schema**: `unflattenArguments` never verified whether a parameter's schema actually allowed an object. If an endpoint declared two plain string query parameters, `region` and `label`, passing `{ region: "eu", label: { region: "us" } }` sailed straight into `serializeQueryParams`. Seeing `isPlainObject(value)`, the serializer exploded `label` into top-level `region=us`, overwriting the sibling `region` parameter.
2. **No ownership or collision checks on exploded keys**: Even for a genuine `type: "object"` query parameter, writing straight to `serialized[propertyName]` skipped `additionalProperties: false`, ignored collisions with sibling query parameters (including case variants like `Region` or bracketed forms like `[region]` that many web frameworks normalize into `region`), and allowed duplicate writes when both `filter[region]` and a `deepObject` `filter: { region }` hit the same key.

---

## 3. Cookie Delimiter Injection and Silent Cookie Wiping

The third bug split neatly across two small lines in two files. Each looked fine on its own, and together they broke cookie isolation.

First, `buildRequest` in `director.ts` joined raw cookie values without encoding RFC 6265 delimiters:

```ts
// ts/src/server/openapi/director.ts (<= 1.20.0)
const cookiePairs = Object.entries(cookieParams).map(
  ([key, value]) => `${key}=${queryScalarToStr(value)}`,
)
if (cookiePairs.length > 0) {
  headers.cookie = cookiePairs.join('; ')
}
```

If an operation exposed a harmless cookie parameter like `theme`, passing `theme: "dark; account=other"` emitted `theme=dark; account=other`, smuggling a second cookie pair past the adapter.

Second, `sendRequest` in `execute.ts` merged header layers with a flat last-write-wins loop:

```ts
// ts/src/server/openapi/execute.ts (<= 1.20.0)
const headers: Record<string, string> = {}
for (const source of [client.headers, authHeaders, directed.headers]) {
  for (const [name, value] of Object.entries(source)) {
    headers[name.toLowerCase()] = value
  }
}
```

If the server configured `Cookie: account=configured; theme=light` in `client.headers`, sending *any* declared cookie parameter (even a completely benign `theme: "dark"`) clobbered `headers.cookie` wholesale and dropped `account=configured`.

---

## Keeping the Impact Scope Honest

As the official Medium advisory notes, this is **not** remote code execution and does **not** leak configured secrets back to the caller:

- **What a caller can do**: A caller already permitted to invoke a generated MCP tool could replace credentials or scoping values pinned by the server author (auth headers, tenant headers, cookies, or sibling query parameters).
- **What stays bounded**: Requests still target the operation's configured host and path, and the caller never reads the server's configured credential values.

There is also an **explicit design boundary** highlighted in the advisory: if your OpenAPI spec *itself* declares a header or cookie parameter with the same name as a credential pinned in `client.headers`, callers can still override that name by design. Strip internal auth headers and session cookies out of the OpenAPI spec before handing it to an MCP server.

---

## How `1.20.1` Closed All Three Cleanly

In [PR #7633](https://github.com/PrefectHQ/fastmcp/pull/7633) (commit [`063d3d4`](https://github.com/PrefectHQ/fastmcp/commit/063d3d4c0b6a7b3ec44ebca5fc3fb218b95833bc)), the maintainers eliminated the root assumptions rather than layering regex band-aids:

| Seam | Before (`<= 1.20.0`) | After (`1.20.1`) |
|---|---|---|
| Empty `parameterMap` | Fell into `__suffix` + default `body` fallback | Explicitly returns `{}` for zero-param routes; rebuilds map for hand-built routes; uses `Object.hasOwn` |
| Query-object explode | Expanded any runtime object with no key check | Checks schema (`admitsObject`), `additionalProperties: false`, normalized sibling names, and duplicate writes |
| Cookie serialization | Raw `${key}=${value}` joined by `; ` | Percent-encodes non-RFC-6265 `cookie-octet` bytes and `%` |
| Cookie header merge | Replaced entire `headers.cookie` string | Merges by cookie name, preserving unrelated configured cookies |

Two snippets from the patch are especially clean. First, removing the empty-map ambiguity in `parameterMapOf`:

```ts
// ts/src/server/openapi/director.ts (1.20.1)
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

A zero-parameter, no-body route now returns `{}` cleanly and drops every undeclared argument with a warning. A hand-built route that actually has parameters or a body rebuilds its map on a cloned copy through the exact same `combineSchemasAndMapParams` path as the parser, with no suffix guessing left anywhere.

Second, RFC 6265 cookie encoding plus name-aware merging:

```ts
// ts/src/server/openapi/director.ts (1.20.1)
function encodeCookie(value: string): string {
  return value.replace(/[^!#$&'()*+\-./0-9:<=>?@A-Z[\]^_`a-z{|}~]/gu, encodeURIComponent)
}

// ts/src/server/openapi/execute.ts (1.20.1)
function mergeCookies(configured: string, requested: string): string {
  const nameOf = (pair: string) => pair.split('=', 1)[0].trim()
  const names = new Set(requested.split(';').map(nameOf))
  const kept = configured.split(';').filter((pair) => pair.trim() && !names.has(nameOf(pair)))
  return [...kept.map((pair) => pair.trim()), requested].join('; ')
}
```

Passing `theme: "dark; account=other"` now produces:

```text
Cookie: account=configured; theme=dark%3B%20account=other
```

The pinned `account=configured` cookie survives intact, and the semicolon stays harmlessly encoded inside `theme`. The patch also guarded `Array.isArray(bodySchema.required)` in `schemas.ts` and landed a 135-line regression suite (`ts/tests/server/openapi/request-ownership.test.ts`) using an in-memory mock `fetch` to lock down every case above.

---

## Three Checks You Can Copy Into Your Own MCP / OpenAPI Adapter

Even if you do not run `fastmcp-ts`, these three checks apply to any OpenAPI-to-tool bridge, agent HTTP runner, or API gateway adapter.

### 1. Never overload `length === 0` to mean "uninitialized"

On any security boundary (parameter maps, allowlists, scope tables), separate "not computed yet" from "computed, and legally empty" using `undefined` or an explicit flag. If a fallback branch runs at all, make it fail closed or recompute from the canonical spec instead of parsing naming suffixes. And always look up caller-supplied keys with `Object.hasOwn` or a `Map` rather than `obj[argName]`.

### 2. Treat `explode` and `Cookie` as real serialization boundaries

- Validate against the parameter's JSON Schema before branching on runtime `isPlainObject` (following `$ref` with cycle protection and `allOf` / `anyOf` / `oneOf`), enforce `additionalProperties: false`, and normalize sibling query names (case + bracket syntax like `a[b]` and `[a]`) so one parameter cannot silently overwrite another.
- Never overwrite `headers.cookie` as an opaque string when layering caller inputs on top of server defaults; encode values to RFC 6265 `cookie-octet` and merge by cookie name.
- Scrub internal auth headers, tenant headers, and session cookies out of your OpenAPI spec *before* generating MCP tools.

### 3. Pin the guardrails in CI with a tiny `ast-grep` rule and mock-`fetch` tests

If your adapter is in TypeScript, a compact `ast-grep` rule catches empty-map suffix fallbacks before they ever reach review:

```yaml
id: openapi-empty-parammap-suffix-fallback
language: typescript
severity: warning
message: "Avoid branching on Object.keys(parameterMap).length > 0 into a __suffix fallback; handle zero-parameter routes explicitly."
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

Pair that with five fast offline mock-`fetch` tests:
1. Invoke a zero-parameter, no-body route with `authorization__header`, `account__cookie`, `page__query`, and a stray body field, and assert all four are dropped while pinned headers stay intact.
2. Pass an object to a `type: "string"` query parameter, and assert rejection before `fetch` runs.
3. Pass a sibling query key (including different casing and `[name]` bracket form) or an undeclared key under `additionalProperties: false`, and assert rejection.
4. Pass `; other=1` inside a declared cookie parameter, and assert `%3B` encoding with no extra cookie pair.
5. Call a cookie-bearing operation when `client.headers` already sets multiple cookies, and assert unrelated configured cookies survive.

One last workflow habit for polyglot repos: whenever a security fix lands in one SDK language (Python, TypeScript, Go, Rust), make a sibling-port check a mandatory box on the PR template. Half of cross-language regressions vanish right there.

---

## Upgrade & Public Timeline

- **Upgrade**: If you run `@prefecthq/fastmcp-ts <= 1.20.0`, upgrade to **`1.20.1` or later**. If you cannot upgrade immediately, the official advisory recommends excluding affected routes (operations with no parameters/body, plus operations with query or cookie parameters) via `routeMaps`.
- **Public timeline**:
  - `2026-12-12`: Python advisory [`GHSA-6gh9-rqmj-453h`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-6gh9-rqmj-453h) published.
  - `2026-12-15`: Python advisory [`GHSA-39xr-fv37-m88f`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-39xr-fv37-m88f) published.
  - `2026-12-22`: TypeScript fix merged in [PR #7633](https://github.com/PrefectHQ/fastmcp/pull/7633) ([`063d3d4`](https://github.com/PrefectHQ/fastmcp/commit/063d3d4c0b6a7b3ec44ebca5fc3fb218b95833bc)), `@prefecthq/fastmcp-ts@1.20.1` released, and [`GHSA-wvqg-vchc-9hx9`](https://github.com/PrefectHQ/fastmcp/security/advisories/GHSA-wvqg-vchc-9hx9) published (Medium, `CWE-20` / `CWE-88` / `CWE-235` / `CWE-639`; credited to `wasabihu`).
