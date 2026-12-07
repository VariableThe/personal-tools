import { test, expect } from "bun:test";
import { deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import JSZip from "jszip";
import { exportImages } from "../lib/export-images";

// Real RGB PNGs with valid per-chunk CRCs and distinct dimensions.
function image(w, h) {
  const number = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([number(data.length), body, number(Bun.hash.crc32(body))]);
  };
  const bytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([number(w), number(h), Buffer.from([8,2,0,0,0])])),
    chunk("IDAT", deflateSync(Buffer.alloc(h * (1 + 3*w)))), chunk("IEND", Buffer.alloc(0))]);
  return { file: new File([bytes], "same.png", {type:"image/png"}), name:"same.png", dataUrl:"" };
}

test("merged PDF respects displayed order and page dimensions", async () => {
  const pdf = await PDFDocument.load(await (await exportImages([image(3,2),image(2,4)], false)).arrayBuffer());
  expect(pdf.getPages().map(p=>p.getSize())).toEqual([{width:3,height:2},{width:2,height:4}]);
});

test("separate export retains both duplicate names as distinct one-page PDFs", async () => {
  const zip = await JSZip.loadAsync(await (await exportImages([image(2,4),image(3,2)], true)).arrayBuffer());
  expect(Object.keys(zip.files)).toEqual(["1-same.pdf","2-same.pdf"]);
  for (const [i, f] of Object.values(zip.files).entries()) {
    const pdf = await PDFDocument.load(await f.async("uint8array"));
    expect(pdf.getPages().map(p=>p.getSize())).toEqual([i ? {width:3,height:2} : {width:2,height:4}]);
  }
});

test("unsupported canvas raises an error rather than returning a blank page", async () => {
  const oldDoc = globalThis.document, oldImage = globalThis.Image;
  try {
    globalThis.document = { createElement: () => ({ getContext: () => null }) };
    globalThis.Image = class { set src(_) { queueMicrotask(() => this.onload()); } };
    const item = {file:new File([], "test.webp", {type:"image/webp"}),name:"test.webp", dataUrl:"data:image/webp;base64,"};
    await expect(exportImages([item], false)).rejects.toThrow("Canvas unavailable");
  } finally {
    if (oldDoc === undefined) delete globalThis.document; else globalThis.document=oldDoc;
    if (oldImage === undefined) delete globalThis.Image; else globalThis.Image=oldImage;
  }
});
