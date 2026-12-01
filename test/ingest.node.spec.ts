import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";

import type { KnowledgeChunk } from "../src/knowledge/schema";

const run = promisify(execFile);
const tsx = createRequire(import.meta.url).resolve("tsx/cli");
const script = fileURLToPath(new URL("../scripts/ingest.ts", import.meta.url));
const sourceId = "kunnskap-øvelse";

async function createFixture(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "knowledge-ingest-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "content"));
  return directory;
}

async function writeSource(
  directory: string,
  filename: string,
  headings: string[],
  id = sourceId,
) {
  const frontMatter = [
    "---",
    `id: ${id}`,
    "title: Fixture Source",
    "source_type: profile",
    "language: en",
    "last_verified: 2026-11-30",
    "portfolio_url: https://example.com/",
    "---",
  ].join("\n");
  const sections = headings.map((heading) => `## ${heading}\n\nBody for ${heading}.`);
  await writeFile(
    path.join(directory, "content", filename),
    [frontMatter, ...sections].join("\n\n"),
    "utf8",
  );
}

function runIngestion(directory: string) {
  return run(process.execPath, [tsx, script], { cwd: directory });
}

function readOutput(directory: string) {
  return readFile(path.join(directory, "generated", "knowledge-chunks.json"), "utf8");
}

it("keeps short IDs and IDs of exactly 64 UTF-8 bytes in the existing format", async () => {
  const directory = await createFixture();
  await writeSource(directory, "source.md", ["Café Overview", "A".repeat(41)]);

  await runIngestion(directory);
  const chunks = JSON.parse(await readOutput(directory)) as KnowledgeChunk[];

  expect(chunks.map(({ id }) => id)).toEqual([
    `${sourceId}--cafe-overview--001`,
    `${sourceId}--${"a".repeat(41)}--001`,
  ]);
  expect(Buffer.byteLength(chunks[1].id, "utf8")).toBe(64);
});

it("shortens long IDs by UTF-8 byte length and hashes the full original ID", async () => {
  const directory = await createFixture();
  const sharedHeading = "B".repeat(41);
  const headings = [`${sharedHeading}C`, `${sharedHeading}D`];
  await writeSource(directory, "source.md", headings);

  await runIngestion(directory);
  const chunks = JSON.parse(await readOutput(directory)) as KnowledgeChunk[];
  expect(chunks).toHaveLength(headings.length);

  for (const [index, chunk] of chunks.entries()) {
    const heading = headings[index];
    const originalId = `${sourceId}--${heading.toLowerCase()}--001`;
    expect(originalId.length).toBe(64);
    expect(Buffer.byteLength(originalId, "utf8")).toBe(65);
    const hash = createHash("sha256").update(originalId).digest("hex").slice(0, 12);

    expect(chunk).toEqual({
      id: `${sourceId}--${"b".repeat(32)}--${hash}`,
      sourceId,
      sourceType: "profile",
      title: "Fixture Source",
      section: heading,
      language: "en",
      text: `Body for ${heading}.`,
      lastVerified: "2026-11-30",
      links: { portfolio: "https://example.com/" },
    });
    expect(Buffer.byteLength(chunk.id, "utf8")).toBe(64);
  }

  expect(chunks[0].id).not.toBe(chunks[1].id);
});

it("writes identical chunks on repeated ingestion runs", async () => {
  const directory = await createFixture();
  await writeSource(directory, "source.md", ["Overview", "A very long heading ".repeat(8).trim()]);

  await runIngestion(directory);
  const originalOutput = await readOutput(directory);
  await runIngestion(directory);

  expect(await readOutput(directory)).toBe(originalOutput);
});

it("reports duplicates across source files before replacing the output", async () => {
  const directory = await createFixture();
  await writeSource(directory, "first.md", ["Café Overview"]);
  await runIngestion(directory);
  const originalOutput = await readOutput(directory);
  await writeSource(directory, "second.md", ["Cafe Overview"]);

  await expect(runIngestion(directory)).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringMatching(
      /Duplicate generated chunk ID "kunnskap-øvelse--cafe-overview--001".*second\.md.*Cafe Overview.*first\.md.*Café Overview/s,
    ),
  });
  expect(await readOutput(directory)).toBe(originalOutput);
});

it("reports when the source ID leaves insufficient bytes for a hash", async () => {
  const directory = await createFixture();
  const longSourceId = "ø".repeat(26);
  await writeSource(directory, "source.md", ["Long section heading"], longSourceId);

  await expect(runIngestion(directory)).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining(
      `Source ID "${longSourceId}" is too long to preserve in a 64-byte chunk ID with a hash`,
    ),
  });
});
