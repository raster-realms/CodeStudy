// Makes the Marketplace page (packages/vscode/README.md) from the main README: the same text, with every relative
// link and image pointing at the GitHub repository, so screenshots and docs work on the store page too.
// Runs as part of `npm run package`. Edit the main README, not the generated one.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/raster-realms/CodeStudy";
const RAW = "https://raw.githubusercontent.com/raster-realms/CodeStudy/main";

const here = dirname(fileURLToPath(import.meta.url));
const main = readFileSync(join(here, "..", "..", "README.md"), "utf8");

const absolute = (target, image) => {
  if (/^(https?:|mailto:|#)/.test(target)) return target;
  if (target.startsWith("../../")) return `${REPO}/${target.slice("../../".length)}`; // e.g. ../../releases/latest
  return image ? `${RAW}/${target}` : `${REPO}/blob/main/${target}`;
};

const page = main
  .replace(/(<img[^>]*\bsrc=")([^"]+)(")/g, (_, a, src, b) => a + absolute(src, true) + b)
  .replace(/(<a[^>]*\bhref=")([^"]+)(")/g, (_, a, href, b) => a + absolute(href, false) + b)
  .replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (_, bang, text, target) => `${bang}[${text}](${absolute(target, bang === "!")})`);

writeFileSync(
  join(here, "README.md"),
  `<!-- Made from the main README by store-readme.mjs for the Marketplace page. Edit that one instead. -->\n${page}`,
);
console.log("store-readme: README.md made from the main README");
