import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { deckContentToPdf, extractDeckContent } from "../lib/pptx-pdf";

const slideXml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${body}</p:spTree></p:cSld>
</p:sld>`;

const textShape = (text: string) => `<p:sp>
  <p:nvSpPr><p:cNvPr id="1" name="Text"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="914400"/></a:xfrm></p:spPr>
  <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></p:txBody>
</p:sp>`;

const chartFrame = `<p:graphicFrame>
  <p:nvGraphicFramePr><p:cNvPr id="2" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="4572000"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart/></a:graphicData></a:graphic>
</p:graphicFrame>`;

const connectorShape = `<p:cxnSp>
  <p:nvCxnSpPr><p:cNvPr id="3" name="Connector"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
  <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="4572000"/></a:xfrm></p:spPr>
</p:cxnSp>`;

const imageWithoutGeometry = `<p:pic>
  <p:nvPicPr><p:cNvPr id="4" name="Image"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="rIdImage"/></p:blipFill><p:spPr/>
</p:pic>`;

async function fixtureSlide(slide: string, raster?: Uint8Array, layout?: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "ppt/presentation.xml",
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="1" r:id="rId1"/></p:sldIdLst></p:presentation>`
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`
  );
  zip.file("ppt/slides/slide1.xml", slide);
  const relationships: string[] = [];
  if (raster) {
    zip.file("ppt/media/fixture.png", raster);
    relationships.push('<Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/fixture.png"/>');
  }
  if (layout) {
    zip.file("ppt/slideLayouts/slideLayout1.xml", layout);
    relationships.push('<Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>');
  }
  if (relationships.length) {
    zip.file("ppt/slides/_rels/slide1.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + relationships.join("") + "</Relationships>");
  }
  return zip.generateAsync({ type: "uint8array" });
}

async function fixture(body: string): Promise<Uint8Array> {
  return fixtureSlide(slideXml(body));
}

const fontRoot = join(process.cwd(), "public");
globalThis.fetch = async (input: string | URL | Request) => {
  const path = typeof input === "string" ? input : input.toString();
  const bytes = await readFile(join(fontRoot, path.replace(/^\//, "")));
  return new Response(bytes, { status: 200 });
};

const unicodeDeck = await extractDeckContent(await fixture(textShape("Résumé — café — 😀")));
assert.equal(unicodeDeck.unsupported.length, 0);
const unicodePdf = await deckContentToPdf(unicodeDeck, { deckName: "unicode-fixture" });
assert.equal((await PDFDocument.load(unicodePdf)).getPageCount(), 1);
if (process.env.PPTX_PDF_ARTIFACT) await writeFile(process.env.PPTX_PDF_ARTIFACT, unicodePdf);

const chartDeck = await extractDeckContent(await fixture(chartFrame));
assert.deepEqual(chartDeck.unsupported, [{ slide: 1, kinds: ["chart"] }]);
await assert.rejects(
  () => deckContentToPdf(chartDeck, { deckName: "chart-fixture" }),
  /unsupported visual content.*slide 1: chart/
);

const japaneseDeck = await extractDeckContent(await fixture(textShape("日本語")));
await assert.rejects(
  () => deckContentToPdf(japaneseDeck, { deckName: "japanese-fixture" }),
  /embedded font cannot render these characters: 日/
);

const connectorDeck = await extractDeckContent(await fixture(connectorShape));
assert.deepEqual(connectorDeck.unsupported, [{ slide: 1, kinds: ["cxnSp shape"] }]);
await assert.rejects(
  () => deckContentToPdf(connectorDeck, { deckName: "connector-fixture" }),
  /unsupported visual content.*slide 1: cxnSp shape/
);

const missingTreeDeck = await extractDeckContent(
  await fixtureSlide(
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld/></p:sld>`
  )
);
assert.deepEqual(missingTreeDeck.unsupported, [{ slide: 1, kinds: ["slide missing shape tree"] }]);
await assert.rejects(
  () => deckContentToPdf(missingTreeDeck, { deckName: "missing-tree-fixture" }),
  /unsupported visual content.*slide 1: slide missing shape tree/
);

const malformedImageDeck = await extractDeckContent(await fixture(imageWithoutGeometry));
assert.deepEqual(malformedImageDeck.unsupported, [{ slide: 1, kinds: ["image without geometry"] }]);
await assert.rejects(
  () => deckContentToPdf(malformedImageDeck, { deckName: "malformed-image-fixture" }),
  /unsupported visual content.*slide 1: image without geometry/
);

const raster = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC",
  "base64"
); // two distinguishable pixels: red on the left, green on the right
const image = (fill: string, preset = "rect") => `<p:pic>
  <p:blipFill><a:blip r:embed="rIdImage"/>${fill}</p:blipFill>
  <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="4572000" cy="2286000"/></a:xfrm>
  <a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const stretch = "<a:stretch><a:fillRect/></a:stretch>";
const plainImage = await extractDeckContent(await fixtureSlide(slideXml(image(stretch)), raster));
assert.equal(plainImage.unsupported.length, 0);
assert.equal((await PDFDocument.load(await deckContentToPdf(plainImage, { deckName: "uncropped-fixture" }))).getPageCount(), 1);

// Never put an original raster into the PDF if the red pixel was cropped,
// masked, or the picture metadata is ambiguous.
for (const shape of [
  image('<a:srcRect l="50000"/>' + stretch),
  image("<a:srcRect/>" + stretch),
  image('<a:stretch><a:fillRect l="50000"/></a:stretch>'),
  image(stretch, "ellipse"),
]) {
  const cropped = await extractDeckContent(await fixtureSlide(slideXml(shape), raster));
  assert.deepEqual(cropped.unsupported, [{ slide: 1, kinds: ["image with cropped, clipped or ambiguous fill"] }]);
  assert.equal(cropped.slides[0].shapes.length, 0, "Original pixels must not enter the render model");
  await assert.rejects(
    () => deckContentToPdf(cropped, { deckName: "cropped-fixture" }),
    /unsupported visual content.*image with cropped, clipped or ambiguous fill/
  );
}


const rgbFill = '<a:solidFill><a:srgbClr val="081A37"/></a:solidFill>';
const slideWithBg = (shapes: string, fill = rgbFill) => slideXml(shapes).replace(
  "<p:cSld>",
  "<p:cSld><p:bg><p:bgPr>" + fill + "<a:effectLst/></p:bgPr></p:bg>"
);
const whiteTitle = textShape("White text on the original dark blue background")
  .replace("<p:cNvSpPr/>", '<p:cNvSpPr txBox="1"/>')
  .replace('<a:rPr sz="1800"/>', '<a:rPr sz="1800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr>');
const darkDeck = await extractDeckContent(await fixtureSlide(slideWithBg(whiteTitle)));
assert.deepEqual(darkDeck.unsupported, []);
assert.deepEqual(darkDeck.slides[0].background, { r: 8 / 255, g: 26 / 255, b: 55 / 255 });
const rendered = await deckContentToPdf(darkDeck, { deckName: "solid-background-fixture" });
assert.equal((await PDFDocument.load(rendered)).getPageCount(), 1);

for (const fill of [
  '<a:gradFill/>',
  '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>',
  '<a:solidFill><a:srgbClr val="081A37"><a:alpha val="50000"/></a:srgbClr></a:solidFill>',
]) {
  const deck = await extractDeckContent(await fixtureSlide(slideWithBg(whiteTitle, fill)));
  await assert.rejects(() => deckContentToPdf(deck, { deckName: "complex-background" }), /complex slide background/);
}
for (const text of [
  whiteTitle.replace('<p:cNvPr id="1" name="Text"/>', '<p:cNvPr id="1" name="Text" hidden="1"/>'),
  whiteTitle.replace('val="FFFFFF"', 'val="081A37"'),
  whiteTitle.replace('<a:xfrm>', '<a:xfrm rot="60000">'),
  whiteTitle + whiteTitle,
  textShape("Inherited text is unsupported"),
]) {
  const deck = await extractDeckContent(await fixtureSlide(slideWithBg(text)));
  await assert.rejects(() => deckContentToPdf(deck, { deckName: "unexpected-foreground" }), /unsupported or overlapping foreground/);
}

const inheritedLayout = '<p:sldLayout><p:cSld><p:spTree>' + textShape("Inherited decoration") + "</p:spTree></p:cSld></p:sldLayout>";
const layoutDeck = await extractDeckContent(await fixtureSlide(slideWithBg(whiteTitle), undefined, inheritedLayout));
await assert.rejects(() => deckContentToPdf(layoutDeck, { deckName: "inherited-decoration" }), /inherited layout/);
const croppedOnDark = await extractDeckContent(await fixtureSlide(slideWithBg(
  whiteTitle + image('<a:srcRect l="50000"/>' + stretch),
), raster));
assert(croppedOnDark.slides[0].shapes.every((shape) => shape.kind !== "image"));
await assert.rejects(
  () => deckContentToPdf(croppedOnDark, { deckName: "cropped-image-on-dark-background" }),
  /image with cropped, clipped or ambiguous fill/
);
const hidden = await extractDeckContent(await fixtureSlide(slideWithBg(whiteTitle).replace("<p:sld ", '<p:sld show="0" ')));
await assert.rejects(() => deckContentToPdf(hidden, { deckName: "hidden-slide" }), /hidden slide/);
const clipped = await extractDeckContent(await fixtureSlide(slideWithBg(whiteTitle.replace('cy="914400"', 'cy="12700"'))));
await assert.rejects(() => deckContentToPdf(clipped, { deckName: "clipped-text" }), /text would escape the text box/);

if (process.argv.includes("--pixels")) {
  // The PDF above is from the same extraction and render functions the export
  // button calls. Rasterize it locally to check actual appearance, not XML.
  const rasterized = spawnSync("pdftoppm", ["-r", "72", "-singlefile", "-"], {
    input: Buffer.from(rendered),
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(rasterized.error);
  assert.equal(rasterized.status, 0, rasterized.stderr.toString());
  const ppm = rasterized.stdout;
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\r?\n/.exec(ppm.subarray(0, 100).toString("latin1"));
  assert(header, "Poppler must emit a color PPM image");
  const w = Number(header[1]), h = Number(header[2]);
  const pixels = ppm.subarray(header[0].length);
  assert.equal(pixels.length, w * h * 3);
  const rgb = (x: number, y: number) => pixels.subarray((y * w + x) * 3, (y * w + x) * 3 + 3);
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) {
    assert.deepEqual([...rgb(x, y)], [8, 26, 55], "corners must preserve the specified slide color");
  }
  let white = 0;
  for (let y = 72; y < 144; y++) {
    for (let x = 72; x < 792; x++) {
      if (rgb(x, y).every((component) => component > 240)) white++;
    }
  }
  assert(white > 100, "the actual output must render the white foreground on the dark slide");
  console.log("Synthetic PDF pixels verified: dark corners and visible white title");
}

console.log("pptx-pdf regression fixtures passed");
