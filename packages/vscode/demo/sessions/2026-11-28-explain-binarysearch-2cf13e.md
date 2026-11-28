<!-- codestudy-session {"id":"s-725d982cf13e","title":"Explain: binarySearch","kind":"explain","created":"2026-11-28T07:14:59.833Z","updated":"2026-11-28T07:15:51.352Z","ai":"Claude Code","code":{"path":"search.ts","startLine":2,"endLine":12,"code":"export function binarySearch(items: readonly number[], target: number): number {\n  let low = 0;\n  let high = items.length - 1;\n  while (low <= high) {\n    const mid = (low + high) >>> 1;\n    if (items[mid] === target) return mid;\n    if (items[mid] < target) low = mid + 1;\n    else high = mid - 1;\n  }\n  return -1;\n}","where":"in the working tree","scope":"method","name":"binarySearch"},"notebook":{"version":2,"cells":[{"id":"c-f9c760b6","type":"chat","question":"What does this method (`binarySearch`) do?","status":"done","output":[{"type":"answer","text":"It is a standard iterative binary search. It looks for `target` in `items`, which must be sorted in ascending order, and returns the index of a match, or `-1` if `target` isn't there. It takes $O(\\log n)$ time and $O(1)$ extra space."},{"type":"points","title":"Key facts","items":[{"text":"It keeps the search window `[low, high]` inclusive and halves it on each loop until the window is empty (`low > high`).","ref":"search.ts:5"},{"text":"`(low + high) >>> 1` is an unsigned right shift, so it computes the midpoint as a whole number rounded down. For array lengths in JS this gives the same result as `Math.floor((low + high) / 2)`.","ref":"search.ts:6"},{"text":"It returns the first matching index it reaches. If the array has duplicates, that is not necessarily the first or last occurrence.","why":"Code that needs the leftmost or rightmost match, or an insertion point, needs a different variant.","ref":"search.ts:7"}]},{"type":"findings","title":"Watch out","items":[{"severity":"low","text":"Nothing checks that `items` is sorted. If it isn't, the function can return `-1` even when `target` is in the array.","ref":"search.ts:2"},{"severity":"low","text":"If `target` is `NaN`, it is never found, because `NaN === NaN` is false.","ref":"search.ts:7"}]}],"usage":{"inputTokens":2,"cacheReadTokens":0,"cacheWriteTokens":36117,"outputTokens":1070,"costUsd":0.310344,"turns":1,"models":["claude-opus-5-5"]}},{"id":"c-235aff44","type":"math","question":"How does the search halve the range each step?","status":"done","output":[{"type":"answer","text":"Each step picks the midpoint $m = \\lfloor (\\ell + h)/2 \\rfloor$ of the inclusive range $[\\ell, h]$, compares `items[mid]` with `target`, and keeps only one side, either $[\\ell, m-1]$ or $[m+1, h]$. Each side holds at most $\\lfloor n/2 \\rfloor$ of the current $n = h - \\ell + 1$ candidates, because `mid` itself is dropped as well."},{"type":"formula","title":"Midpoint","latex":"m = \\left\\lfloor \\frac{\\ell + h}{2} \\right\\rfloor","symbols":[{"symbol":"m","code":"mid","meaning":"index that gets probed"},{"symbol":"\\ell","code":"low","meaning":"lowest candidate index (inclusive)"},{"symbol":"h","code":"high","meaning":"highest candidate index (inclusive)"}],"ref":"search.ts:6"},{"type":"formula","title":"Range size after one step","latex":"n' \\le \\left\\lfloor \\frac{n}{2} \\right\\rfloor, \\quad n = h - \\ell + 1","symbols":[{"symbol":"n","code":"high - low + 1","meaning":"candidates before the step"},{"symbol":"n'","code":"high - low + 1 (after update)","meaning":"candidates after `low = mid + 1` or `high = mid - 1`"}],"ref":"search.ts:8-9"},{"type":"points","title":"Steps, invariant, complexity","items":[{"text":"Invariant: if `target` is in `items`, its index lies in $[\\ell, h]$. Sorting guarantees that `items[mid] < target` rules out everything at or left of `mid`, and `items[mid] > target` rules out everything at or right of `mid`.","ref":"search.ts:8"},{"text":"Since $m - \\ell = \\lfloor (n-1)/2 \\rfloor$ and $h - m = \\lceil (n-1)/2 \\rceil$, both sides have at most $\\lfloor n/2 \\rfloor$ elements. The loop stops when $n = 0$ (`low > high`).","ref":"search.ts:5"},{"text":"Starting from $n$ candidates, the range is empty after at most $\\lfloor \\log_2 n \\rfloor + 1$ iterations, so the search takes $O(\\log n)$ time. `>>> 1` is an unsigned shift, so it computes $\\lfloor\\cdot/2\\rfloor$ correctly for any index sum below $2^{32}$.","ref":"search.ts:6"}]}],"usage":{"inputTokens":4,"cacheReadTokens":59663,"cacheWriteTokens":13251,"outputTokens":1575,"costUsd":0.1494566,"turns":2,"models":["claude-opus-5-5"]}}],"proposals":{"chat":["Why use `>>> 1` instead of `Math.floor(... / 2)`?","Which index is returned when there are duplicates?","What happens if `items` isn't sorted?"],"math":["Derive the exact worst-case iteration count","Prove the loop always terminates","Average comparisons for a successful search"],"pseudo":["Write the loop as recursive pseudocode","Pseudocode for a lower-bound variant"],"uml":["Activity diagram of one loop iteration","State diagram of low/high/mid updates"],"used":["Who calls binarySearch?","Are callers passing sorted arrays?"],"playground":["Search for a missing value in [1,3,5,7]","Search in an empty array","Search an array with duplicates"],"plot":["Iterations vs. array size n","Range size per iteration for n = 1000"]}},"usage":[{"title":"In [1] Chat: What does this method (`binarySearch`) do?","usage":{"inputTokens":2,"cacheReadTokens":0,"cacheWriteTokens":36117,"outputTokens":1070,"costUsd":0.310344,"turns":1,"models":["claude-opus-5-5"]}},{"title":"In [2] Math: How does the search halve the range each step?","usage":{"inputTokens":4,"cacheReadTokens":59663,"cacheWriteTokens":13251,"outputTokens":1575,"costUsd":0.1494566,"turns":2,"models":["claude-opus-5-5"]}}]} -->
# Explain: binarySearch

## In [1] · 💬 Chat: What does this method (`binarySearch`) do?

**It is a standard iterative binary search. It looks for `target` in `items`, which must be sorted in ascending order, and returns the index of a match, or `-1` if `target` isn't there. It takes $O(\log n)$ time and $O(1)$ extra space.**

**Key facts**

1. It keeps the search window `[low, high]` inclusive and halves it on each loop until the window is empty (`low > high`). (`search.ts:5`)
2. `(low + high) >>> 1` is an unsigned right shift, so it computes the midpoint as a whole number rounded down. For array lengths in JS this gives the same result as `Math.floor((low + high) / 2)`. (`search.ts:6`)
3. It returns the first matching index it reaches. If the array has duplicates, that is not necessarily the first or last occurrence. (`search.ts:7`)
   *Code that needs the leftmost or rightmost match, or an insertion point, needs a different variant.*

**Watch out**

- **low**: Nothing checks that `items` is sorted. If it isn't, the function can return `-1` even when `target` is in the array. (`search.ts:2`)
- **low**: If `target` is `NaN`, it is never found, because `NaN === NaN` is false. (`search.ts:7`)

## In [2] · 🧮 Math: How does the search halve the range each step?

**Each step picks the midpoint $m = \lfloor (\ell + h)/2 \rfloor$ of the inclusive range $[\ell, h]$, compares `items[mid]` with `target`, and keeps only one side, either $[\ell, m-1]$ or $[m+1, h]$. Each side holds at most $\lfloor n/2 \rfloor$ of the current $n = h - \ell + 1$ candidates, because `mid` itself is dropped as well.**

**Midpoint**

$$m = \left\lfloor \frac{\ell + h}{2} \right\rfloor$$

In `search.ts:6`.

- $m$ (`mid`): index that gets probed
- $\ell$ (`low`): lowest candidate index (inclusive)
- $h$ (`high`): highest candidate index (inclusive)

**Range size after one step**

$$n' \le \left\lfloor \frac{n}{2} \right\rfloor, \quad n = h - \ell + 1$$

In `search.ts:8-9`.

- $n$ (`high - low + 1`): candidates before the step
- $n'$ (`high - low + 1 (after update)`): candidates after `low = mid + 1` or `high = mid - 1`

**Steps, invariant, complexity**

1. Invariant: if `target` is in `items`, its index lies in $[\ell, h]$. Sorting guarantees that `items[mid] < target` rules out everything at or left of `mid`, and `items[mid] > target` rules out everything at or right of `mid`. (`search.ts:8`)
2. Since $m - \ell = \lfloor (n-1)/2 \rfloor$ and $h - m = \lceil (n-1)/2 \rceil$, both sides have at most $\lfloor n/2 \rfloor$ elements. The loop stops when $n = 0$ (`low > high`). (`search.ts:5`)
3. Starting from $n$ candidates, the range is empty after at most $\lfloor \log_2 n \rfloor + 1$ iterations, so the search takes $O(\log n)$ time. `>>> 1` is an unsigned shift, so it computes $\lfloor\cdot/2\rfloor$ correctly for any index sum below $2^{32}$. (`search.ts:6`)
