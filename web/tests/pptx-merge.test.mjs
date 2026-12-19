import { test, expect } from "bun:test";
import JSZip from "jszip";
import { mergePptx, readPptxInfo } from "../lib/pptx-merge";

const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const OD = "application/vnd.openxmlformats-officedocument";
const TYPES = {
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  png: "image/png",
  jpeg: "image/jpeg",
  presentation: `${OD}.presentationml.presentation.main+xml`,
  slides: `${OD}.presentationml.slide+xml`,
  slideLayouts: `${OD}.presentationml.slideLayout+xml`,
  slideMasters: `${OD}.presentationml.slideMaster+xml`,
  notesSlides: `${OD}.presentationml.notesSlide+xml`,
  notesMasters: `${OD}.presentationml.notesMaster+xml`,
  theme: `${OD}.theme+xml`,
};
// The type a part of these decks has, from its extension or else its folder (ppt/<folder>/...).
const typeOf = part =>
  part === "ppt/presentation.xml" ? TYPES.presentation : TYPES[part.split(".").pop()] ?? TYPES[part.split("/")[1]];

const relsPath = part => part.replace(/([^/]+)$/, "_rels/$1.rels");
const rels = items => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${R}/${type}" Target="${target}"/>`).join("") +
  "</Relationships>";
const pml = (tag, inner = "") => `<p:${tag} xmlns:p="${P}" xmlns:r="${R}">${inner}</p:${tag}>`;
const theme = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>`;

// Small but structurally complete deck: slides with speaker notes, a layout, a master, a notes master,
// two themes and a picture. As in real decks, each XML part's type is declared by an Override.
async function deck(slideCount, imageExt) {
  const slides = Array.from({ length: slideCount }, (_, i) => i + 1);
  const sldIds = slides.map(i => `<p:sldId id="${255 + i}" r:id="rId${i + 2}"/>`).join("");
  // part -> [content (null for the picture), relationships as [type, target]]
  const parts = {
    "ppt/presentation.xml": [pml("presentation",
      `<p:sldMasterIdLst><p:sldMasterId id="${2 ** 31}" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst>`),
      [["slideMaster", "slideMasters/slideMaster1.xml"], ["notesMaster", "notesMasters/notesMaster1.xml"],
        ...slides.map(i => ["slide", `slides/slide${i}.xml`])]],
    "ppt/slideMasters/slideMaster1.xml": [pml("sldMaster"),
      [["slideLayout", "../slideLayouts/slideLayout1.xml"], ["theme", "../theme/theme1.xml"]]],
    "ppt/slideLayouts/slideLayout1.xml": [pml("sldLayout"), [["slideMaster", "../slideMasters/slideMaster1.xml"]]],
    "ppt/notesMasters/notesMaster1.xml": [pml("notesMaster"), [["theme", "../theme/theme2.xml"]]],
    "ppt/theme/theme1.xml": [theme, []],
    "ppt/theme/theme2.xml": [theme, []],
    [`ppt/media/image1.${imageExt}`]: [null, []],
  };
  for (const i of slides) {
    parts[`ppt/slides/slide${i}.xml`] = [pml("sld"), [["slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["notesSlide", `../notesSlides/notesSlide${i}.xml`], ...(i === 1 ? [["image", `../media/image1.${imageExt}`]] : [])]];
    parts[`ppt/notesSlides/notesSlide${i}.xml`] = [pml("notes"),
      [["notesMaster", "../notesMasters/notesMaster1.xml"], ["slide", `../slides/slide${i}.xml`]]];
  }
  const zip = new JSZip();
  zip.file("_rels/.rels", rels([["officeDocument", "ppt/presentation.xml"]]));
  for (const [part, [content, partRels]] of Object.entries(parts)) {
    zip.file(part, content ?? new Uint8Array([1, 2, 3, 4]));
    if (partRels.length) zip.file(relsPath(part), rels(partRels));
  }
  const overrides = Object.keys(parts).filter(p => p.endsWith(".xml"))
    .map(p => `<Override PartName="/${p}" ContentType="${typeOf(p)}"/>`).join("");
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="${TYPES.rels}"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="${imageExt}" ContentType="${TYPES[imageExt]}"/>${overrides}</Types>`);
  return zip.generateAsync({ type: "uint8array" });
}

// OPC rules: an Override for the part name wins, else the Default for its extension.
function contentTypes(xml) {
  const elements = [...xml.matchAll(/<(Default|Override)\b([^>]*)>/g)].map(([, tag, attrs]) =>
    ({ tag, ...Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v])) }));
  const ext = part => part.split(".").pop().toLowerCase();
  return {
    overrides: elements.filter(e => e.tag === "Override").map(e => e.PartName.slice(1)),
    resolve: part => elements.find(e => e.tag === "Override" && e.PartName === "/" + part)?.ContentType
      ?? elements.find(e => e.tag === "Default" && e.Extension.toLowerCase() === ext(part))?.ContentType,
  };
}

test("merged deck declares the right content type for every part", async () => {
  const merged = await mergePptx([await deck(2, "png"), await deck(3, "jpeg")]);
  expect((await readPptxInfo(merged)).slideCount).toBe(5);
  const zip = await JSZip.loadAsync(merged);
  const types = contentTypes(await zip.file("[Content_Types].xml").async("string"));
  const parts = Object.keys(zip.files).filter(p => !zip.files[p].dir && p !== "[Content_Types].xml").sort();
  // Parts of the second deck arrive under new names when the first deck already uses theirs.
  for (const p of ["ppt/slides/slide1_m2.xml", "ppt/slides/slide3.xml", "ppt/slideMasters/slideMaster1_m2.xml",
    "ppt/notesMasters/notesMaster1_m2.xml", "ppt/theme/theme2_m2.xml", "ppt/media/image1.jpeg"]) expect(parts).toContain(p);
  expect(parts.map(p => [p, types.resolve(p)])).toEqual(parts.map(p => [p, typeOf(p)]));
  // Every Override names a part of the package, and no part twice.
  expect(types.overrides.filter(p => !parts.includes(p))).toEqual([]);
  expect(new Set(types.overrides).size).toBe(types.overrides.length);
});
