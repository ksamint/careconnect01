// One-off importer: pulls the ontology and the 3D mouth models out of the
// published SmileQuest artifact (a single-file esbuild bundle) into JSON.
// Usage: node --experimental-strip-types scripts/extract-artifact.ts <artifact.html> <outDir>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const [htmlPath, outDir] = process.argv.slice(2);
if (!htmlPath || !outDir) throw new Error("usage: extract-artifact.ts <artifact.html> <outDir>");

const html = readFileSync(htmlPath, "utf8");
const start = html.indexOf("<script>") + "<script>".length;
const end = html.lastIndexOf("</script>");
const bundle = html.slice(start, end);
const cut = bundle.indexOf("var V1={p_wang:pn");
if (cut < 0) throw new Error("model table not found: artifact layout changed");
const head = bundle.slice(0, cut) + "globalThis.__x={K1,pn,fn,hn,mn};})();";

const sandbox: Record<string, unknown> = { TextDecoder, atob, console };
vm.runInNewContext(head, sandbox);
const x = sandbox.__x as Record<string, unknown>;

mkdirSync(join(outDir, "models"), { recursive: true });
writeFileSync(join(outDir, "ontology.json"), JSON.stringify(x.K1, null, 1) + "\n");
const models: Record<string, string> = { p_wang: "pn", p_shen: "fn", p_lin: "hn", p_yu: "mn" };
for (const [person, v] of Object.entries(models)) {
  writeFileSync(join(outDir, "models", `${person}.json`), JSON.stringify(x[v]));
}
console.log("ok", Object.keys(models).length, "models");
