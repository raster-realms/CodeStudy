<!-- codestudy-session {"id":"s-94d6361c03b8","title":"Explain: binarySearch","kind":"explain","created":"2026-11-26T06:51:47.313Z","updated":"2026-11-26T06:52:54.654Z","ai":"Claude Code","code":{"path":"search.ts","startLine":2,"endLine":12,"code":"export function binarySearch(items: readonly number[], target: number): number {\n  let low = 0;\n  let high = items.length - 1;\n  while (low <= high) {\n    const mid = (low + high) >>> 1;\n    if (items[mid] === target) return mid;\n    if (items[mid] < target) low = mid + 1;\n    else high = mid - 1;\n  }\n  return -1;\n}","where":"in the working tree","scope":"method","name":"binarySearch"},"remaining":["pseudo","playground","plot","used"],"usage":[{"title":"Explain: binarySearch","usage":{"inputTokens":4,"cacheReadTokens":56399,"cacheWriteTokens":14134,"outputTokens":571,"costUsd":0.13578780000000001,"turns":2,"models":["claude-opus-5-5"]}},{"title":"🧮 Math","usage":{"inputTokens":4,"cacheReadTokens":58492,"cacheWriteTokens":12087,"outputTokens":1645,"costUsd":0.1413104,"turns":2,"models":["claude-opus-5-5"]}},{"title":"🧩 UML diagram","usage":{"inputTokens":6,"cacheReadTokens":94154,"cacheWriteTokens":12469,"outputTokens":1079,"costUsd":0.1401868,"turns":4,"models":["claude-opus-5-5"]}}]} -->
# Explain: binarySearch

`binarySearch` is the only function in `search.ts`, and it is a standard iterative binary search. It finds the index of `target` in a `readonly` array of numbers that must be sorted in ascending order, as the doc comment at `search.ts:1` says, and returns `-1` if the value isn't there. It keeps an inclusive window `[low, high]` that starts as the whole array. Each pass compares the middle element with the target and either returns that index or throws away the half that can't hold the target, so a search takes $O(\log n)$ comparisons. The most notable detail is `(low + high) >>> 1` at `search.ts:6`: the unsigned right shift is a fast floor-divide by two that always gives a non-negative integer index. That's safe because JavaScript array lengths fit in 32 bits, and it's the JS form of the classic overflow-safe midpoint. If the target appears more than once, the function returns whichever matching index it reaches first, which isn't necessarily the first one in the array. Nothing checks that the input is sorted, and on unsorted input the result is wrong without any error.

## Math

The file holds only this function. Its doc comment at `search.ts:1` states the precondition: `items` must be sorted ascending. The function is a standard iterative binary search over a closed interval $[\ell, h]$.

**Symbols**

| Symbol | Code | Meaning |
|---|---|---|
| $a_0 \le a_1 \le \dots \le a_{n-1}$ | `items` | sorted input |
| $n$ | `items.length` | length |
| $t$ | `target` | value searched for |
| $\ell$ | `low` | left end of the interval still searched (inclusive) |
| $h$ | `high` | right end of the interval still searched (inclusive) |
| $m$ | `mid` | index probed in this iteration |

**Steps**

1. Initialise $\ell = 0$ and $h = n - 1$ (`search.ts:3-4`). The interval is the whole array. If $n = 0$, then $h = -1 < \ell$.
2. While $\ell \le h$, i.e. the interval is not empty (`search.ts:5`):
   - Compute the midpoint (`search.ts:6`):
     $$m = \left\lfloor \frac{\ell + h}{2} \right\rfloor$$
     `>>> 1` is an unsigned right shift. For non-negative integers below $2^{32}$ it equals $\lfloor x/2 \rfloor$.
   - If $a_m = t$, return $m$ (`search.ts:7`).
   - If $a_m < t$, then $t$ cannot be at any index $\le m$, so set $\ell \leftarrow m + 1$ (`search.ts:8`).
   - Otherwise $a_m > t$, so $t$ cannot be at any index $\ge m$. Set $h \leftarrow m - 1$ (`search.ts:9`).
3. When the interval is empty ($\ell > h$), return $-1$ (`search.ts:11`).

**Loop invariant**

$$t \in \{a_0,\dots,a_{n-1}\} \;\Longrightarrow\; \exists\, i \in [\ell, h] : a_i = t$$

The initialisation makes it true, because the interval is the whole array. Each update keeps it true, because sortedness means the discarded half cannot contain $t$. When the loop ends with $\ell > h$, the interval is empty, so $t$ is not in the array and $-1$ is correct.

**Termination and complexity**

Let $s = h - \ell + 1$ be the interval size. Since $\ell \le m \le h$, each non-returning iteration leaves at most $\lfloor s/2 \rfloor$ elements on either side:

$$s_{k+1} \le \left\lfloor \frac{s_k}{2} \right\rfloor, \qquad s_0 = n$$

So the loop runs at most

$$\lfloor \log_2 n \rfloor + 1 \text{ iterations (for } n \ge 1\text{)}$$

- **Time:** $O(\log n)$ comparisons in the worst case, $O(1)$ in the best case (a hit on the first probe).
- **Space:** $O(1)$.

**Edge behaviour (follows from the code)**

- **Duplicates:** if $t$ appears more than once, the function returns *some* index $i$ with $a_i = t$. It is not necessarily the first or the last one.
- **`NaN`:** `NaN === NaN` is false and every `<` comparison with `NaN` is false. A `NaN` target therefore always moves $h$ left and ends at $-1$. A `NaN` inside `items` breaks the sortedness precondition.
- **Overflow:** `>>> 1` is exact only while $\ell + h < 2^{32}$. That is guaranteed for arrays shorter than about $2^{31}$ elements, so it is not a concern in practice.

## UML

```mermaid
sequenceDiagram
    participant C as External caller (none in repo)
    participant BS as binarySearch (search.ts)
    participant A as items: readonly number[]

    Note over C,BS: Exported, but nothing in the repo imports it
    C->>BS: binarySearch(items, target)
    BS->>A: read items.length
    A-->>BS: length (high = length - 1)
    loop while low <= high
        BS->>BS: mid = (low + high) >>> 1
        BS->>A: read items[mid]
        A-->>BS: value
        alt value === target
            BS-->>C: return mid
        else value < target
            BS->>BS: low = mid + 1
        else value > target
            BS->>BS: high = mid - 1
        end
    end
    BS-->>C: return -1
```

- **No caller in the repo.** A grep for `binarySearch` and for `search` (ignoring case and skipping `.codestudy/`) finds only the definition at `search.ts:2`. The function is exported but nothing imports it, so the caller in the diagram is a placeholder for outside code, not a call I found.
- **It calls no other functions.** All it does is read the array: `items.length` once to set the upper bound (`search.ts:4`), then `items[mid]` up to twice per loop pass (`search.ts:7-8`).
- **Midpoint uses an unsigned shift.** `(low + high) >>> 1` at `search.ts:6` returns a whole-number index without calling `Math.floor`.
- **Return values.** It returns `mid` as soon as it finds a match (`search.ts:7`). If the range runs out, it returns `-1` (`search.ts:11`). This only works if the caller passes an array sorted smallest-first, as the doc comment at `search.ts:1` says; the function does not check that.
