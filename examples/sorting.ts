/** Sorts `items` in place, smallest first, and returns it. */
export function insertionSort(items: number[]): number[] {
  for (let i = 1; i < items.length; i++) {
    insertAt(items, i);
  }
  return items;
}

/** Moves items[i] left until everything before it is in order. */
function insertAt(items: number[], i: number): void {
  const key = items[i];
  let j = i - 1;
  while (j >= 0 && items[j] > key) {
    items[j + 1] = items[j];
    j--;
  }
  items[j + 1] = key;
}
