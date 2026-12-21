"use client";

import React, { useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import personalLogo from "./personal-logo.png";
import {
  Layers,
  Scissors,
  RotateCw,
  Stamp,
  Hash,
  FileImage,
  Sliders,
  Crop,
  EyeOff,
  FileText,
  BookOpenText,
  Pipette,
  ChevronDown,
  LockKeyhole,
  ArrowUpRight,
  FolderKanban,
  Image as ImageIcon,
  Presentation,
  Clapperboard,
  ListChecks,
  Zap,
  Mic,
  Search,
  Star,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";

import { MergePdfTool } from "@/components/tools/pdf/merge-pdf";
import "./signal.css";
import { ThemeToggle } from "@/components/theme-toggle";

// Every tool except Merge PDF loads its code (and the libraries it imports) when first shown.
// Merge PDF is the tool the server renders by default, so it is imported with the page.
const loading = () => (
  <p className="py-10 text-center font-mono text-base">Loading tool…</p>
);

const SplitPdfTool = dynamic(() => import("@/components/tools/pdf/split-pdf").then((m) => m.SplitPdfTool), { loading });
const RotatePdfTool = dynamic(() => import("@/components/tools/pdf/rotate-pdf").then((m) => m.RotatePdfTool), { loading });
const WatermarkPdfTool = dynamic(() => import("@/components/tools/pdf/watermark-pdf").then((m) => m.WatermarkPdfTool), { loading });
const PageNumbersPdfTool = dynamic(() => import("@/components/tools/pdf/page-numbers-pdf").then((m) => m.PageNumbersPdfTool), { loading });
const ImagesToPdfTool = dynamic(() => import("@/components/tools/pdf/images-to-pdf").then((m) => m.ImagesToPdfTool), { loading });
const PdfToPngTool = dynamic(() => import("@/components/tools/pdf-to-png").then((m) => m.PdfToPngTool), { loading });
const NotebookLmToPdfTool = dynamic(() => import("@/components/tools/notebooklm-to-pdf").then((m) => m.NotebookLmToPdfTool), { loading });
const PptMergeTool = dynamic(() => import("@/components/tools/ppt/ppt-merge").then((m) => m.PptMergeTool), { loading });

const ImageResizerTool = dynamic(() => import("@/components/tools/image-resizer").then((m) => m.ImageResizerTool), { loading });
const CropImageTool = dynamic(() => import("@/components/tools/image/crop-image").then((m) => m.CropImageTool), { loading });
const WatermarkImageTool = dynamic(() => import("@/components/tools/image/watermark-image").then((m) => m.WatermarkImageTool), { loading });
const RedactBlurTool = dynamic(() => import("@/components/tools/image/redact-blur").then((m) => m.RedactBlurTool), { loading });
const ImageToTextTool = dynamic(() => import("@/components/tools/image-to-text").then((m) => m.ImageToTextTool), { loading });
const ColorExtractorTool = dynamic(() => import("@/components/tools/color-extractor").then((m) => m.ColorExtractorTool), { loading });
const RemoveBgTool = dynamic(() => import("@/components/tools/image/remove-bg").then((m) => m.RemoveBgTool), { loading });
const ImageUpscalerTool = dynamic(() => import("@/components/tools/image/image-upscaler").then((m) => m.ImageUpscalerTool), { loading });

const XmlToCsvTool = dynamic(() => import("@/components/tools/xml-to-csv").then((m) => m.XmlToCsvTool), { loading });
const AudioTranscriberTool = dynamic(() => import("@/components/tools/audio/audio-transcriber").then((m) => m.AudioTranscriberTool), { loading });
const VideoMontageTool = dynamic(() => import("@/components/tools/video/montage-builder").then((m) => m.VideoMontageTool), { loading });
const KeepDiscardTool = dynamic(() => import("@/components/tools/video/keep-or-discard").then((m) => m.KeepDiscardTool), { loading });

interface ToolDef {
  id: string;
  label: string;
  icon: LucideIcon;
}

const CATEGORIES: Record<string, { label: string; icon: LucideIcon; tools: ToolDef[] }> = {
  pdf: {
    label: "PDF",
    icon: FolderKanban,
    tools: [
      { id: "merge", label: "Merge PDF", icon: Layers },
      { id: "split", label: "Split PDF", icon: Scissors },
      { id: "rotate", label: "Rotate PDF", icon: RotateCw },
      { id: "watermark", label: "Watermark", icon: Stamp },
      { id: "numbers", label: "Page Numbers", icon: Hash },
      { id: "img-to-pdf", label: "Images to PDF", icon: FileImage },
      { id: "pdf-to-png", label: "PDF to PNG", icon: ImageIcon },
      { id: "notebooklm", label: "Notes to PDF", icon: BookOpenText },
      { id: "pptx", label: "PPT Merge", icon: Presentation },
    ],
  },
  image: {
    label: "Image",
    icon: ImageIcon,
    tools: [
      { id: "remove-bg", label: "AI Remove BG", icon: Sparkles },
      { id: "upscale", label: "HD Upscaler", icon: Zap },
      { id: "compress", label: "Compress & Resize", icon: Sliders },
      { id: "crop", label: "Crop Image", icon: Crop },
      { id: "watermark-img", label: "Watermark Photo", icon: Stamp },
      { id: "redact", label: "Redact / Blur", icon: EyeOff },
      { id: "ocr", label: "OCR to Text", icon: FileText },
      { id: "color", label: "Color Extractor", icon: Pipette },
    ],
  },
  audio: {
    label: "Audio",
    icon: Mic,
    tools: [{ id: "transcribe", label: "Audio Transcriber", icon: Mic }],
  },
  video: {
    label: "Video",
    icon: Clapperboard,
    tools: [
      { id: "montage", label: "Montage Builder", icon: Clapperboard },
      { id: "sort", label: "Keep or Discard", icon: ListChecks },
    ],
  },
  data: {
    label: "Data",
    icon: FileText,
    tools: [
      { id: "xml", label: "XML / Plist to CSV", icon: FileText },
    ],
  },
};

function categoryOf(toolId: string): string {
  for (const [cat, def] of Object.entries(CATEGORIES)) {
    if (def.tools.some((t) => t.id === toolId)) return cat;
  }
  return "pdf";
}

/** Initial category/tool from ?tool= deep link (or defaults). SSR-safe. */
function initialSelection(): { category: string; tool: string } {
  if (typeof window !== "undefined") {
    const id = new URLSearchParams(window.location.search).get("tool");
    if (id && categoryOf(id) !== "pdf") return { category: categoryOf(id), tool: id };
    if (id) {
      const known = Object.values(CATEGORIES).some((c) => c.tools.some((t) => t.id === id));
      if (known) return { category: "pdf", tool: id };
    }
  }
  return { category: "pdf", tool: "merge" };
}

function initialFavs(): string[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem("vrbl-favs") || "[]");
  } catch {
    return [];
  }
}

const FAVS_KEY = "vrbl-favs";

const TOOL_VIEWS: Record<string, React.ComponentType> = {
  merge: MergePdfTool,
  split: SplitPdfTool,
  rotate: RotatePdfTool,
  watermark: WatermarkPdfTool,
  numbers: PageNumbersPdfTool,
  "img-to-pdf": ImagesToPdfTool,
  "pdf-to-png": PdfToPngTool,
  notebooklm: NotebookLmToPdfTool,
  pptx: PptMergeTool,
  "remove-bg": RemoveBgTool,
  upscale: ImageUpscalerTool,
  compress: ImageResizerTool,
  crop: CropImageTool,
  "watermark-img": WatermarkImageTool,
  redact: RedactBlurTool,
  ocr: ImageToTextTool,
  color: ColorExtractorTool,
  transcribe: AudioTranscriberTool,
  montage: VideoMontageTool,
  sort: KeepDiscardTool,
  xml: XmlToCsvTool,
};

const defaults: Record<string, string> = {
  pdf: "merge", image: "compress", video: "montage", audio: "transcribe", data: "xml",
};
const allTools = Object.entries(CATEGORIES).flatMap(([cat, group]) =>
  group.tools.map((tool) => ({ ...tool, cat }))
);
const listen = () => () => {};

export default function Home() {
  // Use the server default on first paint, then read the local selection.
  const ready = React.useSyncExternalStore(listen, () => true, () => false);
  const [selection] = useState(initialSelection);
  const [category, setCategory] = useState(selection.category);
  const [activeTool, setActiveTool] = useState<Record<string, string>>({
    ...defaults, [selection.category]: selection.tool,
  });
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState<string[]>(initialFavs);
  const favs = ready && Array.isArray(saved) ? saved : [];
  const [expanded, setExpanded] = useState(false);
  const filter = React.useRef<HTMLInputElement>(null);
  const chooser = React.useRef<HTMLButtonElement>(null);
  const current = ready ? category : "pdf";
  const active = ready ? activeTool[current] : defaults.pdf;
  const selected = allTools.find((t) => t.id === active)!;
  const Tool = TOOL_VIEWS[active];
  const search = query.trim().toLowerCase();
  const results = allTools.filter((t) => search
    ? (t.label + " " + t.id + " " + t.cat).toLowerCase().includes(search)
    : t.cat === current
  ).sort((a,b) => Number(favs.includes(b.id)) - Number(favs.includes(a.id)));

  const selectTool = (cat: string, id: string) => {
    setCategory(cat);
    setActiveTool((prev) => ({ ...prev, [cat]: id }));
    setQuery("");
    setExpanded(false);
    if (expanded) chooser.current?.focus();
    const url = new URL(window.location.href);
    url.searchParams.set("tool", id);
    window.history.replaceState(window.history.state, "", url.toString());
  };

  const toggleFav = (id: string) => {
    const next = favs.includes(id) ? favs.filter((f) => f !== id) : [...favs, id];
    setSaved(next);
    try {
      localStorage.setItem(FAVS_KEY, JSON.stringify(next));
    } catch {
      // Persistent storage can be disabled. In-memory stars still work.
    }
  };

  React.useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape" && expanded) {
        setExpanded(false);
        setQuery("");
        chooser.current?.focus();
      }
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      if (window.matchMedia("(max-width: 800px)").matches) setExpanded(true);
      requestAnimationFrame(() => filter.current?.focus());
    };
    document.addEventListener("keydown",shortcut);
    return () => document.removeEventListener("keydown",shortcut);
  }, [expanded]);

  const star = (id: string, label: string) => (
    <button type="button" className="tool-star" aria-pressed={favs.includes(id)}
      title={favs.includes(id) ? "Unfavorite " + label : "Favorite " + label}
      aria-label={favs.includes(id) ? "Unfavorite " + label : "Favorite " + label}
      onClick={() => toggleFav(id)}>
      <Star aria-hidden />
    </button>
  );

  return (
    <main className="suite">
      <header className="suite-mast">
        <h1><span>Tool</span> Suite</h1>
        <nav className="suite-tabs" aria-label="Tool categories">
          {Object.entries(CATEGORIES).map(([cat, def]) => (
            <button key={cat} type="button" aria-pressed={cat === current}
              onClick={() => selectTool(cat,activeTool[cat])}>
              {def.label}
            </button>
          ))}
        </nav>
        <ThemeToggle />
      </header>
      <div className="suite-floor">
        <aside aria-label="Tools" className="suite-menu">
          <div className="suite-fold">
            <button ref={chooser} type="button" aria-controls="suite-chooser" aria-expanded={expanded}
              onClick={() => { setExpanded(!expanded); setQuery(""); }}>
              <selected.icon aria-hidden />{selected.label}<ChevronDown aria-hidden />
            </button>
            {star(active,selected.label)}
          </div>
          <div id="suite-chooser" data-open={expanded}>
            <div className="suite-search">
              <Search aria-hidden />
              <input type="search" value={query} ref={filter} aria-label="Find a tool"
                placeholder="Find a tool" onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && search && results.length) {
                    selectTool(results[0].cat, results[0].id);
                  } else if (event.key === "Escape" && query) {
                    event.preventDefault(); event.stopPropagation(); setQuery("");
                  }
                }} />
              {query && <button type="button" aria-label="Clear search"
                onClick={() => { setQuery(""); filter.current?.focus(); }}><X aria-hidden /></button>}
            </div>
            <nav aria-label="Choose tool">
              {!results.length && <p role="status">No matches.</p>}
              {results.map(({cat,id,label,icon:Icon}) => (
                <div className="tool-item" key={id} data-active={id === active}>
                  <button type="button" aria-pressed={id === active} onClick={() => selectTool(cat,id)}>
                    <Icon aria-hidden /> {label}
                  </button>
                  {star(id,label)}
                </div>
              ))}
            </nav>
          </div>
        </aside>
        <section aria-label={selected.label} className="suite-desk">
          <Tool />
        </section>
      </div>
      <footer className="suite-foot">
        <span><LockKeyhole aria-hidden /> Files stay on your device</span>
        <nav aria-label="More">
          <a href="https://github.com/VariableThe/personal-tools" target="_blank" rel="noreferrer">GitHub <ArrowUpRight aria-hidden /></a>
          <a className="suite-intro" href="https://intro.vrbl.win" target="_blank" rel="noreferrer">
            <Image src={personalLogo} width={27} height={27} alt="" unoptimized /> Intro <ArrowUpRight aria-hidden />
          </a>
        </nav>
      </footer>
    </main>
  );
}
