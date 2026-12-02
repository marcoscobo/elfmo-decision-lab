import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { resolve, relative, isAbsolute } from "node:path";
import { sealCorpus } from "../src/lib/corpus";
const keyPath = process.argv[2];
if (!keyPath) throw Error("Pass a key-file path outside this repository. The key must never be deployed as a file.");
const keyFile = resolve(keyPath), rel = relative(process.cwd(), keyFile);
if (!rel.startsWith("..") && !isAbsolute(rel)) throw Error("The key file must be outside this repository.");
const key = existsSync(keyFile) ? Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex") : randomBytes(32);
if (key.length !== 32) throw Error("Invalid existing key file.");
if (!existsSync(keyFile)) writeFileSync(keyFile, key.toString("hex"), { mode: 0o600, flag: "wx" });
const files = ["rag-index", "golden-datasets"].flatMap(name => {
  const source = `data/${name}.json.gz`;
  if (!existsSync(source)) {
    if (name === "rag-index") throw Error("Build the document index before encrypting it.");
    return [];
  }
  const encrypted = sealCorpus(readFileSync(source), key), file = `data/${name}.enc`;
  writeFileSync(file, encrypted, { mode: 0o600 });
  return [{ file, size: encrypted.length, sha: createHash("sha1").update(encrypted).digest("hex") }];
});
console.log(JSON.stringify({ files }));
