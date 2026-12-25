import { useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type PDFDocumentLoadingTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import { useI18n } from '../i18n';

GlobalWorkerOptions.workerSrc = workerUrl;
// Build/start scripts copy CMaps/fonts/wasm beside the app, never to a CDN.

interface Dimensions { width: number; height: number }
function Page({ doc, number, scale, width, height, measured }: {
  doc: PDFDocumentProxy; number: number; scale: number | null; width: number; height: number;
  measured: (number: number, size: Dimensions) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), text = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!canvas.current || !text.current) return;
    let cancelled = false;
    let rendering: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    let layer: TextLayer | undefined;
    const cv = canvas.current, container = text.current;
    setError('');
    void (async () => {
      const page = await doc.getPage(number);
      if (cancelled) return;
      const natural = page.getViewport({ scale: 1 });
      measured(number, { width: natural.width, height: natural.height });
      const viewport = page.getViewport({ scale: scale ?? Math.max(0.1, (width - 32) / natural.width) });
      const ratio = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
      cv.width = Math.ceil(viewport.width * ratio); cv.height = Math.ceil(viewport.height * ratio);
      cv.style.width = `${viewport.width}px`; cv.style.height = `${viewport.height}px`;
      container.style.setProperty('--scale-factor', String(viewport.scale));
      container.style.setProperty('--total-scale-factor', String(viewport.scale));
      container.style.width = `${viewport.width}px`; container.style.height = `${viewport.height}px`;
      rendering = page.render({ canvas: cv, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      await rendering.promise;
      if (cancelled) return;
      const textContentSource = await page.getTextContent();
      if (cancelled) return;
      layer = new TextLayer({ textContentSource, container, viewport });
      await layer.render();
    })().catch(e => { if (!cancelled) setError(String(e?.message ?? e)); });
    return () => { cancelled = true; rendering?.cancel(); layer?.cancel(); container.replaceChildren(); cv.width = cv.height = 0; };
  }, [doc, number, scale, width, measured]);
  return <div className="pdf-page" data-page={number} style={{ height, minHeight: 50 }}>
    <canvas ref={canvas} /><div ref={text} className="textLayer" />
    {error && <div className="viewer-msg error">{error}</div>}
  </div>;
}

export default function PdfViewer({ url, active, warm }: { url: string; active: boolean; warm: boolean }) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const sizes = useRef(new Map<number, Dimensions>());
  const [revision, changed] = useState(0);
  const [viewport, setViewport] = useState({ top: 0, height: 800 });
  const measured = useCallback((n: number, size: Dimensions) => {
    const prev = sizes.current.get(n);
    if (prev?.width === size.width && prev.height === size.height) return;
    sizes.current.set(n, size); changed(x => x + 1);
  }, []);
  const position = useRef<{ number: number; fraction: number } | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null), [error, setError] = useState('');
  const [scale, setScale] = useState<number | null>(null), [page, setPage] = useState(1), [width, setWidth] = useState(600);
  const [inverted, setInverted] = useState(() => {
    try { return localStorage.getItem('tmuxes.pdfInverted') === 'true'; } catch { return false; }
  });
  useEffect(() => { try { localStorage.setItem('tmuxes.pdfInverted', String(inverted)); } catch { /* storage disabled */ } }, [inverted]);
  useEffect(() => {
    setDoc(null); setError('');
    if (!warm) return;
    let cancelled = false;
    let loading: PDFDocumentLoadingTask | undefined;
    void (async () => {
      // The parent already validated the media, its size and ETag.
      const etag = new URL(url, location.href).searchParams.get('version');
      loading = getDocument({ url, httpHeaders: etag ? { 'If-Range': etag } : undefined,
        rangeChunkSize: 512 * 1024, disableStream: true, disableAutoFetch: true,
        cMapUrl: '/pdf-assets/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdf-assets/standard_fonts/', wasmUrl: '/pdf-assets/wasm/' });
      loading.onPassword = (update: (password: string) => void) => {
        const password = prompt(t.pdfPassword);
        if (password === null) { void loading?.destroy(); setError(t.pdfPassword); }
        else update(password);
      };
      const document = await loading.promise;
      if (!cancelled) setDoc(document);
    })().catch(e => { if (!cancelled) setError(String(e?.message ?? e)); });
    return () => { cancelled = true; void loading?.destroy(); };
  }, [url, t.pdfPassword, warm]);

  // Prefix offsets and two spacers replace one observer and one component per page.
  const offsets = useMemo(() => {
    const result = [0];
    const estimate = sizes.current.get(1) ?? { width: 612, height: 792 };
    for (let n = 1; n <= (doc?.numPages ?? 0); n++) {
      const natural = sizes.current.get(n) ?? estimate;
      result.push(result[n - 1] + 12 + Math.max(50, natural.height * (scale ?? Math.max(0.1, (width - 32) / natural.width))));
    }
    return result;
  }, [doc, revision, width, scale]);
  const indexAt = useCallback((y: number) => {
    let lo = 0, hi = Math.max(0, offsets.length - 2);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (offsets[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }, [offsets]);
  const sync = useCallback(() => {
    const el = host.current;
    if (!el || !active || !doc || !el.clientHeight) return;
    const top = el.scrollTop, height = el.clientHeight;
    const i = indexAt(top);
    position.current = { number: i + 1, fraction: (top - offsets[i]) / (offsets[i + 1] - offsets[i]) };
    setViewport(prev => prev.top === top && prev.height === height ? prev : { top, height });
    if (document.activeElement?.getAttribute('type') !== 'number') setPage(i + 1);
  }, [active, doc, indexAt, offsets]);
  useLayoutEffect(() => {
    const el = host.current, last = position.current;
    if (!doc || !el || !active) return;
    if (last) {
      const i = Math.min(doc.numPages, last.number) - 1;
      el.scrollTop = offsets[i] + Math.min(0.99, last.fraction) * (offsets[i + 1] - offsets[i]);
    }
    sync();
  }, [doc, active, offsets, sync]);
  useEffect(() => {
    const observer = new ResizeObserver(entries => {
      const w = entries[0].contentRect.width;
      if (w) { setWidth(w); sync(); }
    });
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, [sync]);
  const jump = () => {
    if (!host.current || !doc) return;
    const n = Math.max(1, Math.min(doc.numPages, Math.floor(page)));
    setPage(n); host.current.scrollTop = offsets[n - 1]; sync();
  };
  const fit = Math.max(0.1, (width - 32) / (sizes.current.get(page)?.width ?? sizes.current.get(1)?.width ?? 612));
  const first = indexAt(Math.max(0, viewport.top - 600));
  const end = indexAt(viewport.top + viewport.height + 600) + 1;
  return <div className="media-viewer">
    <div className="media-toolbar">
      <button aria-pressed={inverted} onClick={() => setInverted(value => !value)}>{t.pdfInvert}</button>
      <button onClick={() => setScale(null)}>{t.fit}</button>
      <button onClick={() => setScale(s => Math.max(0.25, (s ?? fit) / 1.25))}>−</button>
      <button onClick={() => setScale(s => Math.min(4, (s ?? fit) * 1.25))}>+</button>
      <span>{scale === null ? t.fit : `${Math.round(scale * 100)}%`}</span>
      <label>{t.pageNumber} <input type="number" min={1} max={doc?.numPages ?? 1} value={page} onChange={e => setPage(Number(e.target.value))} onKeyDown={e => { if (e.key === 'Enter') jump(); }} /></label>
      <button onClick={jump}>↵</button><span>/ {doc?.numPages ?? '…'}</span>
    </div>
    <div className={`pdf-surface${inverted ? ' inverted' : ''}`} ref={host} onScroll={sync} tabIndex={0} aria-label={t.preview}>
      {error && <div className="viewer-msg error">{error}</div>}
      {!doc && !error && <div className="viewer-msg">{t.loading}</div>}
      {doc && <>
        <div style={{ height: offsets[first] }} />
        {active && Array.from({ length: end - first }, (_, delta) => {
          const i = first + delta;
          return <Page key={i} doc={doc} number={i + 1} scale={scale} width={width}
            height={offsets[i + 1] - offsets[i] - 12} measured={measured} />;
        })}
        <div style={{ height: offsets.at(-1)! - offsets[end] }} />
      </>}
    </div>
  </div>;
}
