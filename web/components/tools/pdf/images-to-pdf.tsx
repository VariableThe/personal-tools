"use client";

import React, { useEffect, useState } from "react";
import { Upload, FileImage, Download, Trash2, ArrowUp, ArrowDown, CheckCircle2 } from "lucide-react";
import { exportImages } from "@/lib/export-images";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";

interface ImgItem {
  id: string;
  file: File;
  name: string;
  dataUrl: string;
}

export function ImagesToPdfTool() {
  const [images, setImages] = useState<ImgItem[]>([]);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [separate, setSeparate] = useState(false);
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, [pdfUrl]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setLoading(true);
    setPdfUrl(null);
    setError(null);
    try {
      // Promise.all preserves selection order even when smaller files finish first.
      const items = await Promise.all(files.map(file => new Promise<ImgItem>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ id: crypto.randomUUID(), file, name: file.name, dataUrl: String(reader.result) });
        reader.onerror = () => reject(new Error("Could not read " + file.name));
        reader.readAsDataURL(file);
      })));
      setImages(prev => [...prev, ...items]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the selected images.");
    } finally {
      setLoading(false);
    }
  };

  const removeImg = (id: string) => {
    setImages((prev) => prev.filter((i) => i.id !== id));
    setPdfUrl(null);
  };

  const moveUp = (idx: number) => {
    if (idx === 0) return;
    const copy = [...images];
    const temp = copy[idx - 1];
    copy[idx - 1] = copy[idx];
    copy[idx] = temp;
    setImages(copy);
    setPdfUrl(null);
  };

  const moveDown = (idx: number) => {
    if (idx === images.length - 1) return;
    const copy = [...images];
    const temp = copy[idx + 1];
    copy[idx + 1] = copy[idx];
    copy[idx] = temp;
    setImages(copy);
    setPdfUrl(null);
  };

  const handleCreatePdf = async (individual: boolean) => {
    if (images.length === 0) return;

    setProcessing(true);
    setPdfUrl(null);
    setSeparate(individual);
    setError(null);

    try {
      const blob = await exportImages(images, individual);
      setPdfUrl(URL.createObjectURL(blob));
    } catch (err) {
      setError("Failed to create PDF from images: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setProcessing(false);
    }
  };

  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex items-center justify-between">
          <CardTitle className="text-xl font-bold flex items-center gap-2">
            <FileImage className="w-5 h-5 text-primary" />
            Images to PDF Converter
          </CardTitle>
          <Badge variant="outline">
            100% On-Device WASM
          </Badge>
        </div>
        <CardDescription className="text-muted-foreground">
          Convert multiple JPG, PNG, or WEBP photos into one merged PDF or a ZIP of separate PDFs.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        <div className="border-2 border-dashed border-border hover:border-primary/60 rounded-none p-8 transition-all bg-muted/40 text-center">
          <input
            type="file"
            accept="image/*"
            multiple
            id="img-to-pdf-upload"
            disabled={loading || processing}
            className="peer sr-only"
            onChange={handleFileUpload}
          />
          <label
            htmlFor="img-to-pdf-upload"
            className="peer-focus-visible:outline peer-focus-visible:outline-2 cursor-pointer flex flex-col items-center justify-center space-y-3"
          >
            <div className="w-12 h-12 rounded-none bg-primary/10 flex items-center justify-center text-primary group-hover:scale-110 transition-transform">
              <Upload className="w-6 h-6" />
            </div>
            <div>
              <p className="text-base font-semibold text-foreground">Select Image Files</p>
              <p className="text-xs text-muted-foreground mt-1">Select multiple images at once to combine.</p>
            </div>
            <span className="bg-primary text-primary-foreground px-4 py-2 text-sm font-medium">Choose Image Files</span>
          </label>
        </div>

        {error && (
          <Alert variant="destructive">
            {error}
          </Alert>
        )}

        {images.length > 0 && (
          <div className="space-y-4">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <span>Selected Images ({images.length})</span>
              <span>Reorder sequence</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 max-h-80 overflow-y-auto p-1">
              {images.map((img, idx) => (
                <div
                  key={img.id}
                  className="relative rounded-none border border-border bg-background overflow-hidden flex flex-col justify-between group"
                >
                  <div className="h-32 bg-muted/50 flex items-center justify-center p-2">
                    <img src={img.dataUrl} alt={img.name} className="max-h-full max-w-full object-contain" />
                  </div>
                  <div className="p-2 bg-muted/70 border-t border-border flex items-center justify-between">
                    <span className="text-[11px] font-medium text-foreground truncate max-w-[80px]">
                      {idx + 1}. {img.name}
                    </span>
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={loading || processing || idx === 0}
                        onClick={() => moveUp(idx)}
                        className="h-6 w-6 text-muted-foreground"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={loading || processing || idx === images.length - 1}
                        onClick={() => moveDown(idx)}
                        className="h-6 w-6 text-muted-foreground"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={loading || processing}
                        onClick={() => removeImg(img.id)}
                        className="h-6 w-6 text-destructive"
                      >
                        <Trash2 className="w-3 h-3" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-border">
              <Button
                variant="outline"
                disabled={processing || loading}
                onClick={() => { setImages([]); setPdfUrl(null); setError(null); }}
                className="border-border text-muted-foreground hover:text-foreground"
              >
                Clear All
              </Button>
              <Button
                variant="outline"
                onClick={() => handleCreatePdf(true)}
                disabled={processing || loading}
              >
                {processing && separate ? "Generating ZIP…" : "Create separate PDFs (ZIP)"}
              </Button>
              <Button
                onClick={() => handleCreatePdf(false)}
                disabled={processing || loading || images.length === 0}
                className="bg-primary hover:bg-primary/80 text-primary-foreground font-medium px-6"
              >
                {processing && !separate ? "Generating PDF…" : "Create merged PDF"}
              </Button>
            </div>
          </div>
        )}

        {pdfUrl && (
          <div className="p-4 rounded-none bg-emerald-500/10 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-in fade-in duration-300">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              <div>
                <h4 className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">{separate ? "Separate PDFs ready" : "Merged PDF ready"}</h4>
                <p className="text-xs text-muted-foreground">All photos embedded and sized accurately.</p>
              </div>
            </div>
            <a
              href={pdfUrl}
              download={separate ? "individual_pdfs.zip" : "images_album.pdf"}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-primary hover:bg-primary/80 text-primary-foreground rounded-none font-medium text-sm transition-all"
            >
              <Download className="w-4 h-4" />
              {separate ? "Download separate PDFs (ZIP)" : "Download merged PDF"}
            </a>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
