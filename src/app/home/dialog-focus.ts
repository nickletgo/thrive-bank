import type { KeyboardEvent } from "react";

export function trapDialogFocus(
  event: KeyboardEvent<HTMLElement>,
  closeDialog: () => void,
) {
  if (event.key === "Escape") {
    event.preventDefault();
    closeDialog();
    return;
  }
  if (event.key !== "Tab") {
    return;
  }
  const controls = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]",
    ),
  ];
  const first = controls[0];
  const last = controls.at(-1);
  if (!first || !last) {
    return;
  }
  if (event.currentTarget instanceof HTMLDialogElement) {
    // Safari's default Tab order can skip buttons inside a native dialog.
    event.preventDefault();
    const index = controls.findIndex((control) => control === document.activeElement);
    const nextIndex = event.shiftKey
      ? (index <= 0 ? controls.length - 1 : index - 1)
      : (index + 1) % controls.length;
    controls[nextIndex].focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
