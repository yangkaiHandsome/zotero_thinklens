import { ThinkLensAddon } from "./addon";

const addon = new ThinkLensAddon();

if (typeof Zotero !== "undefined") {
  (Zotero as any).ThinkLens = addon;
}

export default addon;
