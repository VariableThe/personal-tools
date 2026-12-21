/**
 * Slide-content export: .pptx -> PDF, fully on-device.
 *
 * A browser cannot faithfully rasterize PowerPoint rendering, so this
 * extracts a deliberately small, audited subset of slide content (text runs,
 * raster pictures, and tables) and lays it out on same-aspect PDF pages with
 * pdf-lib. This is not a PowerPoint renderer: if a slide contains content
 * outside that subset, export fails instead of silently dropping it.
 */

import JSZip from "jszip";
import { PDFDocument, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { parseXml, findAll, child, children, localName, type XmlNode } from "./pptx-xml";
import { resolvePart, relsPathFor } from "./pptx-merge";

const EMU_PER_PT = 12700;
type Rgb = { r: number; g: number; b: number };

export interface TextRun {
  text: string;
  sizePt: number;
  bold: boolean;
  italic: boolean;
  color: Rgb;
}

export interface Paragraph {
  align: "left" | "center" | "right";
  runs: TextRun[];
}

export type SlideShape =
  | { kind: "text"; x: number; y: number; w: number; h: number; paragraphs: Paragraph[] }
  | { kind: "image"; x: number; y: number; w: number; h: number; data: Uint8Array; ext: string }
  | {
      kind: "table";
      x: number;
      y: number;
      w: number;
      h: number;
      colWidths: number[];
      rows: Paragraph[][][];
    };

export interface SlideContent {
  background?: Rgb;
  shapes: SlideShape[];
  unsupported: string[];
}

export interface DeckContent {
  slides: SlideContent[];
  widthPt: number;
  heightPt: number;
  unsupported: Array<{ slide: number; kinds: string[] }>;
}

function emuToPt(v: number): number {
  return v / EMU_PER_PT;
}

function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace(/[^0-9a-fA-F]/g, "").padEnd(6, "0").slice(0, 6);
  return {
    r: parseInt(h.slice(0, 2), 16) / 255,
    g: parseInt(h.slice(2, 4), 16) / 255,
    b: parseInt(h.slice(4, 6), 16) / 255,
  };
}

/** Map DrawingML scheme colors to concrete RGB (light scheme colors become dark for print). */
function schemeToRgb(name: string): { r: number; g: number; b: number } {
  switch (name) {
    case "hlink":
      return hexToRgb("0B5FFF");
    case "folHlink":
      return hexToRgb("7C3AED");
    default:
      return { r: 0, g: 0, b: 0 };
  }
}

function runColor(solidFill: XmlNode | null): { r: number; g: number; b: number } {
  if (!solidFill) return { r: 0, g: 0, b: 0 };
  const srgb = child(solidFill, "srgbClr");
  if (srgb?.attrs["val"]) return hexToRgb(srgb.attrs["val"]);
  const scheme = child(solidFill, "schemeClr");
  if (scheme?.attrs["val"]) return schemeToRgb(scheme.attrs["val"]);
  return { r: 0, g: 0, b: 0 };
}

function parseParagraph(p: XmlNode, defaultSizePt: number): Paragraph {
  const pPr = child(p, "pPr");
  const algn = pPr?.attrs["algn"];
  const align = algn === "ctr" ? "center" : algn === "r" ? "right" : "left";
  const defRPr = pPr ? child(pPr, "defRPr") : null;
  const defSize = defRPr?.attrs["sz"] ? num(defRPr.attrs["sz"], 0) / 100 : defaultSizePt;
  const runs: TextRun[] = [];
  for (const c of p.children) {
    const local = c.tag.includes(":") ? c.tag.slice(c.tag.indexOf(":") + 1) : c.tag;
    if (local === "r" || local === "fld") {
      const rPr = child(c, "rPr");
      const tNodes = findAll(c, "a:t");
      const text = tNodes.map((t) => t.text).join("");
      if (!text) continue;
      runs.push({
        text,
        sizePt: rPr?.attrs["sz"] ? num(rPr.attrs["sz"], 0) / 100 : defSize,
        bold: rPr?.attrs["b"] === "1",
        italic: rPr?.attrs["i"] === "1",
        color: runColor(child(c, "solidFill")),
      });
    } else if (local === "br") {
      runs.push({ text: "\n", sizePt: defSize, bold: false, italic: false, color: { r: 0, g: 0, b: 0 } });
    }
  }
  return { align, runs };
}

function xfrmRect(xfrm: XmlNode | null): { x: number; y: number; w: number; h: number } | null {
  const off = xfrm ? child(xfrm, "off") : null;
  const ext = xfrm ? child(xfrm, "ext") : null;
  if (!off || !ext) return null;
  return {
    x: emuToPt(num(off.attrs["x"], 0)),
    y: emuToPt(num(off.attrs["y"], 0)),
    w: emuToPt(num(ext.attrs["cx"], 0)),
    h: emuToPt(num(ext.attrs["cy"], 0)),
  };
}

interface WalkState {
  zip: JSZip;
  slideDir: string;
  embedById: Record<string, string>;
  shapes: SlideShape[];
  unsupported: string[];
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

function placeRect(
  st: WalkState,
  r: { x: number; y: number; w: number; h: number }
): { x: number; y: number; w: number; h: number } {
  return {
    x: st.dx + r.x * st.sx,
    y: st.dy + r.y * st.sy,
    w: Math.max(0, r.w * st.sx),
    h: Math.max(0, r.h * st.sy),
  };
}

// A crop is not a redaction: embedding the original raster can expose pixels
// PowerPoint intentionally hides. Accept only the unambiguous full rectangle.
function fullRasterBlip(picture: XmlNode, properties: XmlNode | null): XmlNode | null {
  const fills = children(picture, "blipFill");
  if (fills.length !== 1 || fills[0].text.trim()) return null;
  const [blip, stretch, ...other] = fills[0].children;
  if (!blip || localName(blip.tag) !== "blip" || blip.children.length || blip.text.trim() || other.length) {
    return null;
  }
  if (stretch) {
    if (localName(stretch.tag) !== "stretch" || stretch.text.trim() || Object.keys(stretch.attrs).length) {
      return null;
    }
    const [rect, ...extra] = stretch.children;
    if (extra.length || (rect && (
      localName(rect.tag) !== "fillRect" || Object.keys(rect.attrs).length || rect.children.length || rect.text.trim()
    ))) return null;
  }
  if (properties) {
    const presets = children(properties, "prstGeom");
    if (children(properties, "custGeom").length || presets.length > 1) return null;
    if (presets.length && presets[0].attrs["prst"] !== "rect") return null;
  }
  return blip;
}


function emptyElement(node: XmlNode): boolean {
  return !node.children.length && !node.text.trim() && !Object.keys(node.attrs).length;
}

function opaqueRgb(fill: XmlNode | null): Rgb | null {
  if (!fill || localName(fill.tag) !== "solidFill" || fill.children.length !== 1
    || fill.text.trim() || Object.keys(fill.attrs).length) return null;
  const [color] = fill.children;
  const val = color.attrs["val"];
  if (localName(color.tag) !== "srgbClr" || !val || !/^[0-9a-f]{6}$/i.test(val)
    || color.children.length || color.text.trim() || Object.keys(color.attrs).length !== 1) return null;
  return hexToRgb(val);
}

function solidBackground(bg: XmlNode): Rgb | null {
  const [props] = bg.children;
  if (!props || localName(props.tag) !== "bgPr" || bg.children.length !== 1
    || bg.text.trim() || props.text.trim() || Object.keys(bg.attrs).length
    || Object.keys(props.attrs).length) return null;
  const [fill, effects, ...rest] = props.children;
  if (rest.length || (effects && (localName(effects.tag) !== "effectLst" || !emptyElement(effects)))) return null;
  return opaqueRgb(fill ?? null);
}

// An inherited decoration could obscure the slide's own text in PowerPoint.
// Only empty/placeholder-only layouts and visible masters are supported here.
function placeholdersOnly(layer: XmlNode): boolean {
  const scene = child(layer, "cSld");
  const tree = scene && child(scene, "spTree");
  return Boolean(tree?.children.every((shape) => {
    const name = localName(shape.tag);
    if (name === "nvGrpSpPr" || name === "grpSpPr") return true;
    if (name !== "sp") return false;
    const info = child(shape, "nvSpPr");
    const properties = info && child(info, "nvPr");
    return Boolean(properties && child(properties, "ph"));
  }));
}

async function hasPlainInheritedLayers(
  zip: JSZip, slidePath: string, slide: XmlNode, relationships: XmlNode | null
): Promise<boolean> {
  function linkedPart(part: string, rels: XmlNode | null, kind: string): string | null {
    const matches = rels ? children(rels, "Relationship").filter((rel) =>
      rel.attrs["Type"]?.endsWith("/" + kind)
    ) : [];
    if (!matches.length) return null;
    if (matches.length !== 1 || matches[0].attrs["TargetMode"] === "External" || !matches[0].attrs["Target"]) {
      throw new Error("Ambiguous slide layout reference");
    }
    const path = resolvePart(part.split("/").slice(0, -1).join("/"), matches[0].attrs["Target"]);
    if (!path) throw new Error("Unsupported slide layout reference");
    return path;
  }

  try {
    const layoutPath = linkedPart(slidePath, relationships, "slideLayout");
    if (!layoutPath) return true;
    const layoutFile = zip.file(layoutPath);
    if (!layoutFile) return false;
    const layout = parseXml(await layoutFile.async("string")).root;
    if (localName(layout.tag) !== "sldLayout" || !placeholdersOnly(layout)) return false;
    if (["0", "false"].includes(slide.attrs["showMasterSp"] ?? "")
      || ["0", "false"].includes(layout.attrs["showMasterSp"] ?? "")) return true;
    const relsFile = zip.file(relsPathFor(layoutPath));
    const rels = relsFile ? parseXml(await relsFile.async("string")).root : null;
    const masterPath = linkedPart(layoutPath, rels, "slideMaster");
    const masterFile = masterPath ? zip.file(masterPath) : null;
    if (!masterFile) return false;
    const master = parseXml(await masterFile.async("string")).root;
    return localName(master.tag) === "sldMaster" && placeholdersOnly(master);
  } catch {
    return false;
  }
}

function plainTextOnColor(
  node: XmlNode, background: Rgb, width: number, height: number
): Extract<SlideShape, { kind: "text" }> | null {
  const metadata = child(node, "nvSpPr");
  const flags = metadata && child(metadata, "cNvPr");
  const textbox = metadata && child(metadata, "cNvSpPr");
  const inheriting = metadata && child(metadata, "nvPr");
  if (!flags || !["0", "false"].includes(flags.attrs["hidden"] ?? "0") || textbox?.attrs["txBox"] !== "1"
    || !inheriting || !emptyElement(inheriting)) return null;
  if (node.children.length !== 3 || node.text.trim()
    || node.children.some((item) => !["nvSpPr", "spPr", "txBody"].includes(localName(item.tag)))) return null;

  const props = child(node, "spPr");
  const xfrm = props && child(props, "xfrm");
  const rect = xfrmRect(xfrm);
  const coordinates = (item: XmlNode | null, attrs: string[]) =>
    Boolean(item && !item.children.length && !item.text.trim() && Object.keys(item.attrs).length === attrs.length
      && attrs.every((key) => /^-?\d{1,14}$/.test(item.attrs[key] ?? "")));
  if (!props || !xfrm || !rect || rect.w <= 0 || rect.h <= 0 || rect.x < 0 || rect.y < 0
    || rect.x + rect.w > width || rect.y + rect.h > height || Object.keys(xfrm.attrs).length
    || xfrm.children.length !== 2 || !coordinates(child(xfrm, "off"), ["x", "y"])
    || !coordinates(child(xfrm, "ext"), ["cx", "cy"])) return null;
  if (props.children.some((item) => item !== xfrm
    && !(localName(item.tag) === "noFill" && emptyElement(item))
    && !(localName(item.tag) === "prstGeom" && item.attrs["prst"] === "rect"
      && item.children.every((n) => localName(n.tag) === "avLst" && emptyElement(n))))) return null;

  const body = child(node, "txBody");
  const bodyProps = body && child(body, "bodyPr");
  if (!body || !bodyProps || Object.entries(bodyProps.attrs).some(([key, value]) => key !== "wrap" || value !== "none")
    || bodyProps.children.some((item) => localName(item.tag) !== "spAutoFit" || !emptyElement(item))) return null;
  if (body.children.some((item) => item !== bodyProps && localName(item.tag) !== "p"
    && !(localName(item.tag) === "lstStyle" && emptyElement(item)))) return null;
  const paragraphs: Paragraph[] = [];
  for (const p of children(body, "p")) {
    const pPr = child(p, "pPr");
    if (pPr && (pPr.children.length || pPr.text.trim()
      || Object.entries(pPr.attrs).some(([key, value]) => key !== "algn" || !["l", "ctr", "r"].includes(value)))) {
      return null;
    }
    const para: Paragraph = { align: pPr?.attrs["algn"] === "ctr" ? "center" : pPr?.attrs["algn"] === "r" ? "right" : "left", runs: [] };
    for (const item of p.children) {
      if (item === pPr || (localName(item.tag) === "endParaRPr" && !item.children.length && !item.text.trim())) continue;
      if (localName(item.tag) !== "r" || item.children.length !== 2) return null;
      const rPr = child(item, "rPr"), text = child(item, "t");
      const ink = rPr && rPr.children.length === 1 ? opaqueRgb(child(rPr, "solidFill")) : null;
      const rSize = rPr?.attrs["sz"];
      if (!ink || !text || text.children.length || !rSize || !/^\d{3,5}$/.test(rSize)
        || Object.keys(rPr?.attrs ?? {}).some((key) => !["sz", "b", "lang", "dirty"].includes(key))
        || (ink.r === background.r && ink.g === background.g && ink.b === background.b)) return null;
      if (text.text) {
        para.runs.push({ text: text.text, sizePt: Number(rSize) / 100, bold: rPr?.attrs["b"] === "1", italic: false, color: ink });
      }
    }
    paragraphs.push(para);
  }
  return { kind: "text", ...rect, paragraphs };
}

async function walkSpTree(st: WalkState, tree: XmlNode): Promise<void> {
  for (const node of tree.children) {
    const local = node.tag.includes(":") ? node.tag.slice(node.tag.indexOf(":") + 1) : node.tag;
    if (local === "sp") {
      const spPr = child(node, "spPr");
      const rect = xfrmRect(spPr ? child(spPr, "xfrm") : null);
      if (!rect) {
        st.unsupported.push("shape without geometry");
        continue;
      }
      const txBody = child(node, "txBody");
      if (!txBody) {
        st.unsupported.push("drawn shape");
        continue;
      }
      const nvPr = child(child(node, "nvSpPr") ?? { tag: "", attrs: {}, children: [], text: "" }, "nvPr");
      const phType = nvPr ? child(nvPr, "ph")?.attrs["type"] : undefined;
      const isTitle = phType === "title" || phType === "ctrTitle";
      const paras = children(txBody, "p").map((p) => parseParagraph(p, isTitle ? 32 : 16));
      if (paras.some((p) => p.runs.some((r) => r.text.trim()))) {
        st.shapes.push({ kind: "text", ...placeRect(st, rect), paragraphs: paras });
      }
    } else if (local === "pic") {
      const picPr = child(node, "spPr");
      const rect = xfrmRect(picPr ? child(picPr, "xfrm") : null);
      if (!rect) {
        st.unsupported.push("image without geometry");
        continue;
      }
      const blip = fullRasterBlip(node, picPr);
      if (!blip) {
        st.unsupported.push("image with cropped, clipped or ambiguous fill");
        continue;
      }
      const embed = Object.entries(blip.attrs).find(([k]) => k === "r:embed" || k.endsWith(":embed"))?.[1];
      const target = embed ? st.embedById[embed] : undefined;
      const abs = target ? resolvePart(st.slideDir, target) : null;
      if (!abs) {
        st.unsupported.push("image with missing relationship");
        continue;
      }
      const f = st.zip.file(abs);
      if (!f) {
        st.unsupported.push("image with missing data");
        continue;
      }
      const ext = (abs.split(".").pop() ?? "").toLowerCase();
      if (ext !== "png" && ext !== "jpg" && ext !== "jpeg") {
        st.unsupported.push(`image format ${ext || "unknown"}`);
        continue;
      }
      st.shapes.push({ kind: "image", ...placeRect(st, rect), data: await f.async("uint8array"), ext });
    } else if (local === "graphicFrame") {
      const rect = xfrmRect(child(node, "xfrm"));
      if (!rect) {
        st.unsupported.push("graphic without geometry");
        continue;
      }
      const tbl = findAll(node, "a:tbl")[0];
      if (tbl) {
        const grid = child(tbl, "tblGrid");
        const colWidths = grid ? children(grid, "gridCol").map((g) => emuToPt(num(g.attrs["w"], 0))) : [];
        const rows: Paragraph[][][] = [];
        for (const tr of children(tbl, "tr")) {
          const row: Paragraph[][] = [];
          for (const tc of children(tr, "tc")) {
            const txBody = child(tc, "txBody");
            const cell: Paragraph[] = [];
            if (txBody) {
              for (const p of children(txBody, "p")) cell.push(parseParagraph(p, 12));
            }
            row.push(cell.length ? cell : [{ align: "left", runs: [] }]);
          }
          if (row.length) rows.push(row);
        }
        if (rows.length && colWidths.length) {
          st.shapes.push({ kind: "table", ...placeRect(st, rect), colWidths, rows });
        } else {
          st.unsupported.push("table with incomplete structure");
        }
      } else {
        // Charts, SmartArt, and other graphic frames cannot be reconstructed
        // from their text alone without losing the visual data.
        st.unsupported.push(findAll(node, "c:chart").length ? "chart" : "graphic frame");
      }
    } else if (local === "grpSp") {
      const grpPr = child(node, "grpSpPr");
      const xfrm = grpPr ? child(grpPr, "xfrm") : null;
      const off = xfrm ? child(xfrm, "off") : null;
      const ext = xfrm ? child(xfrm, "ext") : null;
      const chOff = xfrm ? child(xfrm, "chOff") : null;
      const chExt = xfrm ? child(xfrm, "chExt") : null;
      if (off && ext && chOff && chExt) {
        const chW = num(chExt.attrs["cx"], 0);
        const chH = num(chExt.attrs["cy"], 0);
        const child2: WalkState = {
          ...st,
          dx: st.dx + (emuToPt(num(off.attrs["x"], 0)) - emuToPt(num(chOff.attrs["x"], 0))) * st.sx,
          dy: st.dy + (emuToPt(num(off.attrs["y"], 0)) - emuToPt(num(chOff.attrs["y"], 0))) * st.sy,
          sx: chW ? st.sx * (num(ext.attrs["cx"], 0) / chW) : st.sx,
          sy: chH ? st.sy * (num(ext.attrs["cy"], 0) / chH) : st.sy,
        };
        await walkSpTree(child2, node);
        st.unsupported = child2.unsupported;
      } else {
        st.unsupported.push("group without geometry");
      }
    } else if (local !== "nvGrpSpPr" && local !== "grpSpPr") {
      // Do not silently omit connectors, OLE objects, alternate content, or
      // future DrawingML nodes that this handout renderer cannot reproduce.
      st.unsupported.push(`${local} shape`);
    }
  }
}

export async function extractDeckContent(data: ArrayBuffer | Uint8Array): Promise<DeckContent> {
  const zip = await JSZip.loadAsync(data);
  const get = async (p: string): Promise<string> => {
    const f = zip.file(p);
    if (!f) throw new Error(`Missing part: ${p}`);
    return f.async("string");
  };
  const presXml = await get("ppt/presentation.xml");
  const presRelsXml = await get("ppt/_rels/presentation.xml.rels");
  const pres = parseXml(presXml).root;
  const szNode = findAll(pres, "p:sldSz")[0];
  const widthPt = emuToPt(szNode?.attrs["cx"] ? Number(szNode.attrs["cx"]) : 12192000);
  const heightPt = emuToPt(szNode?.attrs["cy"] ? Number(szNode.attrs["cy"]) : 6858000);

  const { slidePartPaths } = await import("./pptx-merge");
  const slides = slidePartPaths(presXml, presRelsXml);
  const out: DeckContent = { slides: [], widthPt, heightPt, unsupported: [] };

  for (let slideIndex = 0; slideIndex < slides.length; slideIndex++) {
    const slidePath = slides[slideIndex];
    const slideDir = slidePath.split("/").slice(0, -1).join("/");
    const embedById: Record<string, string> = {};
    const relsFile = zip.file(relsPathFor(slidePath));
    const rels = relsFile ? parseXml(await relsFile.async("string")).root : null;
    if (rels) {
      for (const r of children(rels, "Relationship")) {
        if (r.attrs["TargetMode"] === "External") continue;
        embedById[r.attrs["Id"]] = r.attrs["Target"] ?? "";
      }
    }
    const slideDoc = parseXml(await get(slidePath));
    const tree = child(slideDoc.root, "cSld");
    const spTree = tree && child(tree, "spTree");
    const st: WalkState = { zip, slideDir, embedById, shapes: [], unsupported: [], dx: 0, dy: 0, sx: 1, sy: 1 };
    let background: Rgb | undefined;
    if (["0", "false"].includes(slideDoc.root.attrs["show"] ?? "")) {
      st.unsupported.push("hidden slide");
    } else if (!tree) {
      st.unsupported.push("slide missing cSld");
    } else if (!spTree) {
      st.unsupported.push("slide missing shape tree");
    } else {
      const fills = children(tree, "bg");
      if (!fills.length) {
        await walkSpTree(st, spTree);
      } else {
        const color = fills.length === 1 ? solidBackground(fills[0]) : null;
        if (!color || children(slideDoc.root, "cSld").length !== 1 || children(tree, "spTree").length !== 1
          || !(await hasPlainInheritedLayers(zip, slidePath, slideDoc.root, rels))) {
          st.unsupported.push("complex slide background or inherited layout");
        } else {
          background = color;
          for (const node of spTree.children) {
            const kind = localName(node.tag);
            if (kind === "nvGrpSpPr" || (kind === "grpSpPr" && emptyElement(node))) continue;
            if (kind === "pic" && !fullRasterBlip(node, child(node, "spPr"))) {
              st.unsupported.push("image with cropped, clipped or ambiguous fill");
              continue;
            }
            const text = kind === "sp" ? plainTextOnColor(node, color, widthPt, heightPt) : null;
            if (!text || st.shapes.some((other) => other.x < text.x + text.w && text.x < other.x + other.w
              && other.y < text.y + text.h && text.y < other.y + other.h)) {
              st.unsupported.push("background slide with unsupported or overlapping foreground");
              continue;
            }
            st.shapes.push(text);
          }
        }
      }
    }
    out.slides.push({ shapes: st.shapes, unsupported: st.unsupported, background });
    if (st.unsupported.length) out.unsupported.push({ slide: slideIndex + 1, kinds: st.unsupported });
  }
  return out;
}

/**
 * Embedded-subset-font technique (as used by pptx-to-pdf et al): pdf-lib's
 * built-in standard fonts only cover WinAnsi and throw on tabs, smart
 * quotes, emoji, CJK and friends. Embedding DejaVu Sans (subset automatically
 * by pdf-lib) renders all of that directly — no lossy ASCII mapping.
 * Fonts are fetched once per session from /public/fonts and embedded per
 * document. Italic falls back to regular (no oblique file bundled).
 */
let cachedFontBytes: { regular: Uint8Array; bold: Uint8Array } | null = null;

async function loadFontBytes(): Promise<{ regular: Uint8Array; bold: Uint8Array }> {
  if (!cachedFontBytes) {
    const [regular, bold] = await Promise.all(
      ["/fonts/DejaVuSans.ttf", "/fonts/DejaVuSans-Bold.ttf"].map(async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load font ${url} (${res.status})`);
        return new Uint8Array(await res.arrayBuffer());
      })
    );
    cachedFontBytes = { regular, bold };
  }
  return cachedFontBytes;
}

const embeddedFonts = new WeakMap<PDFDocument, { regular: PDFFont; bold: PDFFont }>();

async function getFont(pdf: PDFDocument, bold: boolean): Promise<PDFFont> {
  let entry = embeddedFonts.get(pdf);
  if (!entry) {
    pdf.registerFontkit(fontkit);
    const bytes = await loadFontBytes();
    entry = {
      regular: await pdf.embedFont(bytes.regular),
      bold: await pdf.embedFont(bytes.bold),
    };
    embeddedFonts.set(pdf, entry);
  }
  return bold ? entry.bold : entry.regular;
}

interface LineBit {
  text: string;
  font: PDFFont;
  size: number;
  width: number;
  color: { r: number; g: number; b: number };
}

/** Strip C0 controls (except \n and \t, which the embedded font renders).
 *  Everything else passes through untouched — the embedded subset font
 *  handles Unicode directly instead of lossy ASCII mapping. */
function stripControls(s: string): string {
  return s.replace(/\t/g, " ").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}

function missingGlyphs(deck: DeckContent, fontBytes: { regular: Uint8Array; bold: Uint8Array }): string[] {
  const fonts = {
    regular: fontkit.create(fontBytes.regular),
    bold: fontkit.create(fontBytes.bold),
  };
  const missing = new Set<string>();
  for (const slide of deck.slides) {
    for (const shape of slide.shapes) {
      const paragraphs = shape.kind === "text" ? shape.paragraphs : shape.kind === "table" ? shape.rows.flat(2) : [];
      for (const para of paragraphs) {
        for (const run of para.runs) {
          const font = run.bold ? fonts.bold : fonts.regular;
          for (const character of stripControls(run.text)) {
            if (font.glyphForCodePoint(character.codePointAt(0) ?? 0).id === 0) missing.add(character);
          }
        }
      }
    }
  }
  return [...missing];
}

/** Wrap a paragraph into lines of (text, font, size) bits within maxWidth. */
async function wrapParagraph(
  pdf: PDFDocument,
  para: Paragraph,
  maxWidth: number
): Promise<{ lines: LineBit[][]; lineHeight: number }> {
  const bits: (LineBit & { para: Paragraph })[] = [];
  for (const run of para.runs) {
    const font = await getFont(pdf, run.bold);
    const size = Math.min(72, Math.max(6, run.sizePt));
    // Strip control characters only; the embedded font renders everything else.
    for (const chunk of stripControls(run.text).split("\n")) {
      for (const word of chunk.split(/(\s+)/)) {
        if (!word) continue;
        bits.push({
          text: word,
          font,
          size,
          width: font.widthOfTextAtSize(word, size),
          color: run.color,
          para,
        });
      }
      bits.push({ text: "\n", font, size, width: 0, color: run.color, para });
    }
  }
  const lines: LineBit[][] = [];
  let line: LineBit[] = [];
  let lineW = 0;
  let lineH = 0;
  const flush = () => {
    if (line.length) lines.push(line);
    line = [];
    lineW = 0;
    lineH = 0;
  };
  for (const b of bits) {
    if (b.text === "\n") {
      flush();
      continue;
    }
    const h = b.size * 1.2;
    if (/^\s+$/.test(b.text) && line.length === 0) continue; // no leading space
    if (lineW + b.width > maxWidth && line.length > 0) {
      flush();
      if (/^\s+$/.test(b.text)) continue;
    }
    line.push(b);
    lineW += b.width;
    lineH = Math.max(lineH, h);
  }
  flush();
  const height = lines.length
    ? Math.max(...lines.map((l) => Math.max(...l.map((b) => b.size * 1.2))))
    : 12;
  return { lines, lineHeight: height };
}

export interface PdfExportOptions {
  deckName: string;
}

/** Render extracted deck content to PDF bytes (one page per slide). */
export async function deckContentToPdf(
  deck: DeckContent,
  opts: PdfExportOptions
): Promise<Uint8Array> {
  if (deck.unsupported.length) {
    const details = deck.unsupported
      .map(({ slide, kinds }) => `slide ${slide}: ${[...new Set(kinds)].join(", ")}`)
      .join("; ");
    throw new Error(
      `PDF export is unavailable because the deck contains unsupported visual content (${details}). ` +
        "No incomplete PDF was created. Export the original PPTX to preserve fidelity."
    );
  }
  const fontBytes = await loadFontBytes();
  const missing = missingGlyphs(deck, fontBytes);
  if (missing.length) {
    throw new Error(
      `PDF export is unavailable because the embedded font cannot render these characters: ${missing.join(", ")}. ` +
        "No incomplete PDF was created. Export the original PPTX or use a deck with supported glyphs."
    );
  }
  const pdf = await PDFDocument.create();
  pdf.setTitle(opts.deckName);
  const margin = 36;

  // Create one page per slide up front, then render sequentially so
  // slide ordering stays deterministic.
  for (let idx = 0; idx < deck.slides.length; idx++) {
    pdf.addPage([deck.widthPt, deck.heightPt]);
  }

  const renderAll = async () => {
    for (let idx = 0; idx < deck.slides.length; idx++) {
      const slide = deck.slides[idx];
      const page = pdf.getPage(idx);
      if (slide.background) {
        const { r, g, b } = slide.background;
        page.drawRectangle({ x: 0, y: 0, width: deck.widthPt, height: deck.heightPt, color: rgb(r, g, b) });
      }
      const drawText = async (x: number, yTop: number, w: number, paras: Paragraph[], h?: number) => {
        let y = yTop;
        for (const para of paras) {
          const { lines, lineHeight } = await wrapParagraph(pdf, para, Math.max(20, w));
          if (h !== undefined && lines.length > 1) {
            throw new Error("PDF export is unavailable because text would wrap on background slide " + (idx + 1));
          }
          for (const line of lines) {
            const totalW = line.reduce((s, b) => s + b.width, 0);
            let x0 = x;
            if (para.align === "center") x0 = x + Math.max(0, (w - totalW) / 2);
            if (para.align === "right") x0 = x + Math.max(0, w - totalW);
            y -= lineHeight;
            if (h !== undefined && (totalW > w || y - lineHeight * 0.25 < yTop - h)) {
              throw new Error("PDF export is unavailable because text would escape the text box on background slide " + (idx + 1));
            }
            if (y < margin) {
              throw new Error(`PDF export is unavailable because slide ${idx + 1} text does not fit within its page`);
            }
            for (const b of line) {
              if (!b.text.trim()) {
                x0 += b.width;
                continue;
              }
              page.drawText(b.text, {
                x: x0,
                y,
                size: b.size,
                font: b.font,
                color: rgb(b.color.r, b.color.g, b.color.b),
              });
              x0 += b.width;
            }
          }
          y -= lineHeight * 0.25;
        }
      };

      // Never emit a silently blank page: slides with nothing extractable
      // (e.g. EMF/WMF-only diagrams, charts) get an explicit placeholder.
      const placeholder: SlideShape = {
        kind: "text",
        x: margin,
        y: deck.heightPt / 2 - 60,
        w: deck.widthPt - margin * 2,
        h: 120,
        paragraphs: [
          {
            align: "center",
            runs: [
              {
                text: `Slide ${idx + 1}: no extractable text or image content (unsupported elements only)`,
                sizePt: 14,
                bold: false,
                italic: true,
                color: { r: 0.45, g: 0.45, b: 0.45 },
              },
            ],
          },
        ],
      };
      const shapes = slide.shapes.length > 0 || slide.background ? slide.shapes : [placeholder];

      for (const shape of shapes) {
        const top = deck.heightPt - shape.y; // EMU y-down -> PDF y-up
        if (shape.kind === "text") {
          await drawText(shape.x, top, shape.w, shape.paragraphs, slide.background ? shape.h : undefined);
        } else if (shape.kind === "image") {
          const img = shape.ext === "png" ? await pdf.embedPng(shape.data) : await pdf.embedJpg(shape.data);
          const scale = Math.min(shape.w / img.width, shape.h / img.height, 1);
          // Cap upscale at 1x to avoid blurry blowups; anchor top-left.
          const dw = img.width * scale;
          const dh = img.height * scale;
          page.drawImage(img, { x: shape.x, y: top - shape.h, width: dw, height: dh });
        } else if (shape.kind === "table") {
          const totalW = shape.colWidths.reduce((s, w) => s + w, 0) || 1;
          const availW = Math.min(shape.w, deck.widthPt - shape.x - margin);
          const cols = shape.colWidths.map((w) => (w / totalW) * availW);
          let y = top;
          const cellPad = 4;
          for (const row of shape.rows) {
            // Measure row height.
            let rowH = 14;
            const cellLines: { lines: LineBit[][]; lineHeight: number }[][] = [];
            for (let c = 0; c < row.length; c++) {
              const cw = (cols[c] ?? availW / row.length) - cellPad * 2;
              const wrapped = [];
              let maxLh = 10;
              for (const para of row[c]) {
                const r = await wrapParagraph(pdf, para, Math.max(20, cw));
                wrapped.push(r);
                maxLh = Math.max(maxLh, r.lineHeight);
              }
              cellLines.push(wrapped);
              const nLines = wrapped.reduce((s, r) => s + r.lines.length, 0) || 1;
              rowH = Math.max(rowH, nLines * maxLh + cellPad * 2);
            }
            if (y - rowH < margin) {
              throw new Error(`PDF export is unavailable because slide ${idx + 1} table content does not fit within its page`);
            }
            let x = shape.x;
            for (let c = 0; c < row.length; c++) {
              const cw = cols[c] ?? availW / row.length;
              page.drawRectangle({
                x,
                y: y - rowH,
                width: cw,
                height: rowH,
                borderColor: rgb(0.4, 0.4, 0.4),
                borderWidth: 0.75,
              });
              let cy = y - cellPad;
              for (const r of cellLines[c]) {
                for (const line of r.lines) {
                  cy -= r.lineHeight;
                  let cx = x + cellPad;
                  for (const b of line) {
                    if (!b.text.trim()) {
                      cx += b.width;
                      continue;
                    }
                    page.drawText(b.text, {
                      x: cx,
                      y: cy,
                      size: b.size,
                      font: b.font,
                      color: rgb(b.color.r, b.color.g, b.color.b),
                    });
                    cx += b.width;
                  }
                }
              }
              x += cw;
            }
            y -= rowH;
          }
        }
      }

      // Keep an explicitly painted slide free of added handout marks.
      if (slide.background) continue;
      const footerFont = await getFont(pdf, false);
      page.drawText(`Slide ${idx + 1} of ${deck.slides.length}`, {
        x: deck.widthPt - margin - 110,
        y: 18,
        size: 9,
        font: footerFont,
        color: rgb(0.5, 0.5, 0.5),
      });
    }
  };

  return renderAll().then(() => pdf.save());
}
