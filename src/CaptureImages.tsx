import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CaptureAttachment } from "./capture";

export function CaptureImage({ attachment, projectId, onError }: { attachment: CaptureAttachment; projectId: string | null; onError: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let objectUrl: string | undefined;
    setUrl(null);
    invoke<ArrayBuffer>("read_capture", { projectId, id: attachment.id }).then(bytes => {
      if (disposed) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      setUrl(objectUrl);
    }, () => { if (!disposed) onError(); });
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment.id, projectId, onError]);
  if (!url) return <span className="capture-image-loading">Image unavailable</span>;
  const region = attachment.region;
  return <span className="capture-image"><img src={url} alt="Captured desktop" />{region && <span className="capture-boundary" style={{ left: `${region.x / attachment.width * 100}%`, top: `${region.y / attachment.height * 100}%`, width: `${region.width / attachment.width * 100}%`, height: `${region.height / attachment.height * 100}%` }} />}</span>;
}
