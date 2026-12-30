const ITEM = ".airlock-item";
const KEY = "data-key";

/** Focuses the next or previous item of the page. */
export function moveFocus(root: HTMLElement, delta: 1 | -1) {
  const items = Array.from(root.querySelectorAll<HTMLElement>(ITEM));
  const at = items.indexOf(root.doc.activeElement as HTMLElement);
  const next =
    at === -1 ? (delta === 1 ? 0 : items.length - 1) : Math.max(at + delta, 0);
  items[Math.min(next, items.length - 1)]?.focus();
}

export function focusedKey(root: HTMLElement): string | null {
  const active = root.doc.activeElement as HTMLElement | null;
  return active && root.contains(active) ? active.getAttribute(KEY) : null;
}

export function focusKey(root: HTMLElement, key: string | null): boolean {
  const found = Array.from(root.querySelectorAll<HTMLElement>(`[${KEY}]`)).find(
    (el) => el.getAttribute(KEY) === key,
  );
  found?.focus();
  return !!found;
}

/** Null for anything but a text field: a checkbox has no selection. */
function caretOf(el: Element | null): [number, number] | null {
  const { selectionStart, selectionEnd } = (el ??
    {}) as Partial<HTMLInputElement>;
  return typeof selectionStart === "number" && typeof selectionEnd === "number"
    ? [selectionStart, selectionEnd]
    : null;
}

/** Redraws replace the elements, which would drop the focus. */
export function keepingFocus(root: HTMLElement, draw: () => void) {
  const key = focusedKey(root);
  const caret = caretOf(root.doc.activeElement);
  draw();
  if (key === null || !focusKey(root, key) || !caret) return;
  (root.doc.activeElement as HTMLInputElement).setSelectionRange(...caret);
}

/** Marks an element so that it keeps the focus across redraws, and as an item if j and k should stop on it. */
export function keyed(el: HTMLElement, key: string, item = false) {
  el.setAttribute(KEY, key);
  if (item) el.addClass("airlock-item");
}
