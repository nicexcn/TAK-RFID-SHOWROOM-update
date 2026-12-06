"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { matchBulkImages, type BulkImageMatch } from "@/lib/bulkImageMatch";
import { uploadImage } from "@/lib/uploadImage";
import { BULK_PHOTO_ACCEPT, selectBulkPhotos, uploadBulkPhotos, type BulkPhotoResult, type RejectedPhoto } from "@/lib/bulkImageImport";

interface Prod {
  id: string;
  name: string;
  productCode: string | null;
  rfidTag: string | null;
}

type Matched = BulkImageMatch<File, Prod>;

interface BulkResult extends BulkPhotoResult {
  unmatched: number;
}

// Pull image files out of a drop, recursing into dropped folders.
async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const entries = Array.from(dt.items)
    .map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null))
    .filter(Boolean) as any[];
  if (entries.length === 0) return Array.from(dt.files);

  const out: File[] = [];
  async function walk(entry: any): Promise<void> {
    if (entry.isFile) {
      await new Promise<void>((res) => entry.file((f: File) => { out.push(f); res(); }, () => res()));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      await new Promise<void>((res) => {
        const read = () =>
          reader.readEntries(async (ents: any[]) => {
            if (!ents.length) return res();
            for (const e of ents) await walk(e);
            read();
          }, () => res());
        read();
      });
    }
  }
  for (const e of entries) await walk(e);
  return out;
}

export default function BulkImageImport({ onDone }: { onDone?: () => void }) {
  const [products, setProducts] = useState<Prod[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [rejected, setRejected] = useState<RejectedPhoto[]>([]);
  const [catalogError, setCatalogError] = useState("");
  const { matched, unmatched } = useMemo(
    () => matchBulkImages(loadingProducts || catalogError ? [] : selectedFiles, products),
    [selectedFiles, products, loadingProducts, catalogError],
  );
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState<BulkResult | null>(null);
  const [error, setError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch("/api/products?all=true")
      .then((r) => {
        if (!r.ok) throw new Error("Catalog request failed");
        return r.json();
      })
      .then((d) => {
        if (!Array.isArray(d.products)) throw new Error("Invalid catalog response");
        setProducts(d.products);
      })
      .catch(() => setCatalogError("Could not load products for matching"))
      .finally(() => setLoadingProducts(false));
  }, []);

  function handleFiles(fileList: FileList | File[]) {
    if (uploading || fileList.length === 0) return;
    const selection = selectBulkPhotos(Array.from(fileList));
    setResult(null);
    setError(selection.files.length ? "" : "No supported photo files found");
    setProgress({ done: 0, total: 0 });
    setSelectedFiles(selection.files);
    setRejected(selection.rejected);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  // group matched files per product, ordered (cover first)
  function groupMatched(): { product: Prod; files: File[] }[] {
    const map = new Map<string, { product: Prod; items: Matched[] }>();
    for (const m of matched) {
      if (!map.has(m.product.id)) map.set(m.product.id, { product: m.product, items: [] });
      map.get(m.product.id)!.items.push(m);
    }
    return Array.from(map.values()).map(({ product, items }) => ({
      product,
      files: items
        .sort((a, b) => a.n - b.n || a.file.name.localeCompare(b.file.name))
        .map((i) => i.file),
    }));
  }

  async function handleUpload() {
    const groups = groupMatched();
    const total = matched.length;
    if (total === 0) return;
    setUploading(true);
    setError("");
    setProgress({ done: 0, total });

    try {
      const r = await uploadBulkPhotos(
        groups.map((group) => ({ productId: group.product.id, files: group.files })),
        uploadImage,
        async (payloadGroups) => {
          const res = await fetch("/api/products/bulk-images", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ groups: payloadGroups }),
          });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error || "Bulk attach failed");
          return { ...body, errors: body.errors || [] };
        },
        setProgress,
      );
      setResult({ ...r, unmatched: unmatched.length });
      if (r.added > 0) onDone?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setUploading(false);
    }
  }

  function reset() {
    setSelectedFiles([]);
    setRejected([]);
    setResult(null);
    setError("");
    setProgress({ done: 0, total: 0 });
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  const groups = matched.length ? groupMatched() : [];
  const rejectedFeedback = rejected.length > 0 && (
    <div className="mb-4 p-3 rounded-xl text-left text-xs" style={{ background: "#fff7f7", color: "var(--color-danger-soft)" }}>
      <p className="font-medium mb-1">{rejected.length} unsupported / unknown file(s)</p>
      <div className="max-h-28 overflow-y-auto">
        {rejected.map((file, index) => <p key={index} className="[overflow-wrap:anywhere]">{file.name}: {file.reason}</p>)}
      </div>
    </div>
  );

  // ── Result screen ──────────────────────────────────────────────────────────
  if (result) {
    return (
      <div className="text-center">
        <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4"
          style={{ background: result.failed === 0 ? "#d1fae5" : "#fef3c7" }}>
          <svg width="28" height="28" fill="none" stroke={result.failed === 0 ? "#10b981" : "#f59e0b"} strokeWidth="2" viewBox="0 0 24 24">
            {result.failed === 0
              ? <polyline points="20 6 9 17 4 12" />
              : <><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></>}
          </svg>
        </div>
        <h3 className="text-lg font-semibold mb-1" style={{ color: "var(--color-text)" }}>
          {result.added === 0 ? "No images imported" : result.failed === 0 ? "Images imported!" : "Done — some files were skipped"}
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 sm:gap-6 my-5">
          <div className="text-center">
            <p className="text-2xl font-bold" style={{ color: "var(--color-success)" }}>{result.added}</p>
            <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>images added</p>
          </div>
          <div className="text-center">
            <p className="text-2xl font-bold" style={{ color: "#3b82f6" }}>{result.products}</p>
            <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>products</p>
          </div>
          <div className="text-center">
            <p className="text-2xl font-bold" style={{ color: "var(--color-text-muted)" }}>{result.unmatched}</p>
            <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>unmatched</p>
          </div>
          <div className="text-center">
            <p className="text-2xl font-bold" style={{ color: "#ef4444" }}>{result.failed}</p>
            <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>failed</p>
          </div>
        </div>
        {result.errors.length > 0 && (
          <div className="text-left p-3 rounded-xl mb-4 max-h-32 overflow-y-auto" style={{ background: "#fff0f0", border: "1px solid #f5c0c0" }}>
            {result.errors.map((e, i) => <p key={i} className="text-xs [overflow-wrap:anywhere]" style={{ color: "var(--color-danger-soft)" }}>{e}</p>)}
          </div>
        )}
        {rejectedFeedback}
        <button onClick={reset} className="px-5 py-2.5 rounded-xl text-sm font-medium" style={{ background: "var(--color-primary)", color: "var(--color-surface)" }}>
          Import more
        </button>
      </div>
    );
  }

  // ── Picker + preview ───────────────────────────────────────────────────────
  return (
    <div>
      <div className="mb-4 p-4 rounded-xl" style={{ border: "1px solid var(--color-border)" }}>
        <p className="text-xs font-medium mb-1" style={{ color: "var(--color-text)" }}>How to name your files</p>
        <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>
          Name each photo after the product&apos;s <strong>Product Code</strong> or <strong>RFID tag</strong>.
          Add <code className="px-1 rounded" style={{ background: "var(--color-bg)", color: "var(--color-text-muted)" }}>-2</code>,
          <code className="px-1 rounded" style={{ background: "var(--color-bg)", color: "var(--color-text-muted)" }}> -3</code> for extra images.
        </p>
        <p className="text-xs mt-1" style={{ color: "var(--color-text-subtle)" }}>
          e.g. <code>PC-001.jpg</code> (cover), <code>PC-001-2.jpg</code>, <code>PC-001-3.jpg</code> · added after any existing images
        </p>
      </div>

      {/* Dropzone */}
      <div
        className="border-2 border-dashed rounded-xl p-8 text-center mb-4 cursor-pointer transition-colors"
        style={{ borderColor: matched.length || unmatched.length ? "var(--color-primary)" : "var(--color-sidebar)" }}
        onClick={() => fileInputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={async (e) => { e.preventDefault(); handleFiles(await filesFromDrop(e.dataTransfer)); }}
      >
        <input ref={fileInputRef} type="file" accept={BULK_PHOTO_ACCEPT} disabled={uploading} multiple className="hidden"
          onChange={(e) => e.target.files && handleFiles(e.target.files)} />
        <svg className="mx-auto mb-2" width="24" height="24" fill="none" stroke="#cdc3ad" strokeWidth="2" viewBox="0 0 24 24">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" />
        </svg>
        <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>Drag a folder of photos here, or click to select files</p>
        <p className="text-xs mt-1" style={{ color: "var(--color-text-subtle)" }}>Supported photos: PNG, JPEG, WebP, GIF</p>
        <p className="text-xs mt-1" style={{ color: "var(--color-text-subtle)" }}>
          {loadingProducts ? "Loading products…" : catalogError ? "Product catalog unavailable" : `${products.length} products available to match`}
        </p>
      </div>

      {(catalogError || error) && (
        <div className="mb-4 p-3 rounded-xl text-sm whitespace-pre-line" style={{ background: "#fff0f0", color: "var(--color-danger-soft)", border: "1px solid #f5c0c0" }}>{catalogError || error}</div>
      )}

      {rejectedFeedback}

      {/* Match summary */}
      {(matched.length > 0 || unmatched.length > 0) && (
        <div className="mb-4">
          <div className="flex gap-4 mb-2 text-xs">
            <span style={{ color: "var(--color-success)" }}><strong>{matched.length}</strong> matched → {groups.length} products</span>
            {unmatched.length > 0 && <span style={{ color: "#ef4444" }}><strong>{unmatched.length}</strong> unmatched</span>}
          </div>
          <div className="overflow-auto rounded-xl max-h-56" style={{ border: "1px solid var(--color-border)" }}>
            <table className="w-full text-xs min-w-max">
              <thead>
                <tr style={{ background: "var(--color-bg)", borderBottom: "1px solid var(--color-border)" }}>
                  <th className="px-3 py-2 text-left font-medium" style={{ color: "var(--color-text-muted)" }}>Product</th>
                  <th className="px-3 py-2 text-left font-medium" style={{ color: "var(--color-text-muted)" }}>Code / RFID</th>
                  <th className="px-3 py-2 text-center font-medium" style={{ color: "var(--color-text-muted)" }}>Images</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.product.id} style={{ borderBottom: "1px solid var(--color-bg)" }}>
                    <td className="px-3 py-2 whitespace-nowrap" style={{ color: "var(--color-text)" }}>{g.product.name}</td>
                    <td className="px-3 py-2 whitespace-nowrap" style={{ color: "var(--color-text-muted)" }}>{g.product.productCode || g.product.rfidTag}</td>
                    <td className="px-3 py-2 text-center" style={{ color: "var(--color-text)" }}>{g.files.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {unmatched.length > 0 && (
            <details className="mt-2">
              <summary className="text-xs cursor-pointer" style={{ color: "var(--color-danger-soft)" }}>Show {unmatched.length} unmatched file(s)</summary>
              <div className="mt-1 p-2 rounded-lg max-h-28 overflow-y-auto" style={{ background: "#fff7f7" }}>
                {unmatched.map((n) => <p key={n} className="text-xs [overflow-wrap:anywhere]" style={{ color: "var(--color-danger-soft)" }}>{n}</p>)}
              </div>
            </details>
          )}
        </div>
      )}

      {/* Progress */}
      {uploading && (
        <div className="mb-4">
          <div className="flex justify-between text-xs mb-1" style={{ color: "var(--color-text-muted)" }}>
            <span>Uploading…</span><span>{progress.done} / {progress.total}</span>
          </div>
          <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--color-bg)" }}>
            <div className="h-full rounded-full transition-all" style={{ background: "var(--color-primary)", width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-3">
        <button onClick={reset} disabled={uploading}
          className="flex-1 py-2.5 rounded-xl text-sm disabled:opacity-50" style={{ background: "var(--color-bg)", color: "var(--color-text)" }}>
          Clear
        </button>
        <button onClick={handleUpload} disabled={matched.length === 0 || uploading}
          className="flex-1 py-2.5 rounded-xl text-sm font-medium text-white flex items-center justify-center gap-2 disabled:opacity-50"
          style={{ background: "var(--color-primary)" }}>
          {uploading && <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />}
          {uploading ? "Uploading…" : `Upload ${matched.length} image${matched.length === 1 ? "" : "s"}`}
        </button>
      </div>
    </div>
  );
}
