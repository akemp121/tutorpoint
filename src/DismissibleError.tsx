import type { AriaRole } from "react";
import "./DismissibleError.css";

export function DismissibleError({ message, onDismiss, className, role = "alert" }: {
  message: string;
  onDismiss: () => void;
  className?: string;
  role?: AriaRole;
}) {
  return <div className={["dismissible-error", className].filter(Boolean).join(" ")} role={role}>
    <span>{message}</span>
    <button type="button" className="dismissible-error__close" aria-label="Dismiss error" onClick={onDismiss}>×</button>
  </div>;
}
