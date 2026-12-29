import { readFile, writeFile } from "node:fs/promises";

const reactEntry = new URL("../dist/react.js", import.meta.url);
const directive = "\"use client\";\n";
const content = await readFile(reactEntry, "utf8");

if (!content.startsWith("\"use client\";") && !content.startsWith("'use client';")) {
  const mapFile = new URL("../dist/react.js.map", import.meta.url);
  const sourceMap = JSON.parse(await readFile(mapFile, "utf8"));

  // A leading semicolon leaves the new directive line unmapped.
  sourceMap.mappings = `;${sourceMap.mappings}`;

  await writeFile(mapFile, JSON.stringify(sourceMap));
  await writeFile(reactEntry, `${directive}${content}`);
}
