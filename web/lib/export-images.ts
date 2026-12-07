import { PDFDocument } from "pdf-lib";

type SourceImage = { file: File; name: string; dataUrl: string };

export async function exportImages(images: readonly SourceImage[], individual: boolean): Promise<Blob> {
  const doc = await PDFDocument.create();
  const zip = individual ? new (await import("jszip")).default() : null;

  for (const [idx, item] of images.entries()) {
    const target = zip ? await PDFDocument.create() : doc;
    const buffer = await item.file.arrayBuffer();
    let embeddedImg;

    if (item.file.type.includes("png")) {
      embeddedImg = await target.embedPng(buffer);
    } else if (item.file.type.includes("jpeg") || item.file.type.includes("jpg")) {
      embeddedImg = await target.embedJpg(buffer);
    } else {
      // Fallback convert webp/other to png canvas first
      const canvas = document.createElement("canvas");
      const imgEl = new Image();
      await new Promise<void>((resolve, reject) => {
        imgEl.onerror = () => reject(new Error("Could not decode " + item.name));
        imgEl.onload = () => resolve();
        imgEl.src = item.dataUrl;
      });
      canvas.width = imgEl.naturalWidth;
      canvas.height = imgEl.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable while converting " + item.name);
      ctx.drawImage(imgEl, 0, 0);
      const pngDataUrl = canvas.toDataURL("image/png");
      const pngBytes = Uint8Array.from(atob(pngDataUrl.split(",")[1]), (c) => c.charCodeAt(0));
      embeddedImg = await target.embedPng(pngBytes);
    }

    const { width, height } = embeddedImg.scale(1);
    const page = target.addPage([width, height]);
    page.drawImage(embeddedImg, { x: 0, y: 0, width, height });
    if (zip) {
      const name = item.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N} ._-]/gu, "_") || "image";
      zip.file(`${String(idx + 1).padStart(String(images.length).length, "0")}-${name}.pdf`, await target.save());
    }
  }

  return zip ? await zip.generateAsync({ type: "blob" }) : new Blob([new Uint8Array(await doc.save())], { type: "application/pdf" });
}
