import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CaptureAttachment } from "./capture";

export function CaptureImage({ attachment, projectId, onError, showBoundary = true }: { attachment: CaptureAttachment; projectId: string | null; onError: () => void; showBoundary?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let objectUrl: string | undefined;
    setUrl(null);
    setFailed(false);
    invoke<ArrayBuffer | number[]>("read_capture", { projectId, id: attachment.id }).then(bytes => {
      if (disposed) return;
      // Tauri's postMessage transport can return binary responses as arrays.
      const png = Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes;
      objectUrl = URL.createObjectURL(new Blob([png], { type: "image/png" }));
      setUrl(objectUrl);
    }).catch(() => { if (!disposed) { setFailed(true); onError(); } });
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment.id, projectId, onError]);
  if (!url || failed) return <span className="capture-image-loading">{failed ? "Image unavailable" : "Loading…"}</span>;
  const region = attachment.region;
  return <span className="capture-image"><img src={url} alt="Captured desktop" onError={() => { setFailed(true); onError(); }} />{showBoundary && region && <span className="capture-boundary" style={{ left: `${region.x / attachment.width * 100}%`, top: `${region.y / attachment.height * 100}%`, width: `${region.width / attachment.width * 100}%`, height: `${region.height / attachment.height * 100}%` }} />}</span>;
}
