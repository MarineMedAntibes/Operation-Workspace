"use client";

import { useEffect, useState } from "react";

function AttachmentField({ checkId, kind, label }: { checkId: string; kind: string; label: string }) {
  const [files, setFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = `/api/check-attachments?check=${encodeURIComponent(checkId)}&kind=${kind}`;

  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        setFiles(result.names);
      })
      .catch(cause => { if (!controller.signal.aborted) setMessage(cause.message || "Attachments unavailable."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint]);

  return <form className="check-attachment-field" onSubmit={async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const selected = new FormData(form).getAll("file").filter((file): file is File => file instanceof File && file.size > 0);
    setUploading(true);
    setMessage("");
    try {
      const failed: string[] = [];
      for (const file of selected) {
        try {
          const body = new FormData();
          body.set("file", file);
          const response = await fetch(endpoint, { method: "POST", body });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result?.name) throw new Error(result?.error ?? "Upload failed.");
          setFiles(current => [...current, result.name]);
        } catch (cause) {
          failed.push(`${file.name} (${cause instanceof Error ? cause.message : "Upload failed."})`);
        }
      }
      form.reset();
      setMessage(`${selected.length - failed.length} of ${selected.length} files uploaded.${failed.length ? ` Select failed files again to retry: ${failed.join(", ")}` : ""}`);
    } finally {
      setUploading(false);
    }
  }}>
    <label>{label}<input name="file" type="file" multiple={kind === "oxygen"} accept="application/pdf,image/jpeg,image/png" required disabled={loading || uploading} /></label>
    <button className="secondary" disabled={loading || uploading}>{uploading ? "Uploading…" : "Upload"}</button>
    {message && <p role="status">{message}</p>}
    {files.length > 0 && <ul>{files.map(file => <li key={file}>
      <a href={`${endpoint}&file=${encodeURIComponent(file)}`}>{file.slice(38)}</a>
    </li>)}</ul>}
  </form>;
}

export default function CheckAttachments({ checkId, demo }: { checkId: string; demo: boolean }) {
  return <section className="panel workflow-panel">
    <div className="section-heading"><div><h2>Vessel documents</h2>
      <p>{demo ? "Uploads are available in the signed-in workspace." : "PDF, JPG or PNG, up to 3 MB per file."}</p>
    </div></div>
    {!demo && <div className="workflow-form-grid">
      <AttachmentField key={`${checkId}-oxygen`} checkId={checkId} kind="oxygen" label="Oxygen certificates" />
      <AttachmentField key={`${checkId}-registration`} checkId={checkId} kind="registration" label="Ship registration documents" />
    </div>}
  </section>;
}
