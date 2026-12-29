export function startHeaderDrag(event: { button: number; target: EventTarget | null }, startDragging: () => void) {
  if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest("button")) return;
  startDragging();
}
