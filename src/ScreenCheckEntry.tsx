import type { ReactNode } from "react";
import "./ScreenCheckEntry.css";

type ScreenCheckEntryProps = {
  status: "pending" | "saved" | "failed";
  thumbnail?: ReactNode;
};

export function ScreenCheckEntry({ status, thumbnail }: ScreenCheckEntryProps) {
  const statusText = status === "pending" ? (thumbnail ? "Screenshot saved · Checking…" : "Capturing…")
    : status === "saved" ? "Analysis complete"
      : thumbnail ? "Screenshot saved · Analysis did not complete" : "Capture did not complete";
  return <section className="screen-check-entry" aria-label="Screen check">
    <div className="screen-check-heading"><strong>Screen check</strong> <span role="status">{statusText}</span></div>
    {thumbnail && <div className="screen-check-thumbnail">{thumbnail}</div>}
  </section>;
}
