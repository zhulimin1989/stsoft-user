import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Resvg } = require("@resvg/resvg-js");

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "web", "public");

function render(svgName, pngName, width) {
  const svg = readFileSync(join(publicDir, svgName));
  const png = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    background: "rgba(0,0,0,0)",
  }).render().asPng();
  writeFileSync(join(publicDir, pngName), png);
  console.log(`${pngName} ${width}px ${png.length} bytes`);
}

render("stsoft-favicon.svg", "stsoft-kites-favicon.png", 64);
render("stsoft-favicon.svg", "stsoft-favicon-32.png", 32);
render("stsoft-favicon.svg", "stsoft-favicon.png", 64);
render("stsoft-logo-full.svg", "stsoft-logo-full.png", 494);
render("stsoft-logo-full.svg", "logo-stsoft.png", 494);
render("stsoft-logo-full-light.svg", "stsoft-logo-full-light.png", 494);
