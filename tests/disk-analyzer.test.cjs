"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const analyzeDiskFolder = require("../desktop/disk-analyzer.cjs");

test("disk analyzer totals files and ranks child folders without changing files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aura-disk-test-"));
  try {
    await fs.mkdir(path.join(root, "Belgeler"));
    await fs.mkdir(path.join(root, "Videolar"));
    await fs.writeFile(path.join(root, "Belgeler", "not.txt"), "12345");
    await fs.writeFile(path.join(root, "Videolar", "clip.bin"), Buffer.alloc(32));
    await fs.writeFile(path.join(root, "root.dat"), Buffer.alloc(7));
    const before = await fs.readFile(path.join(root, "root.dat"));
    const result = await analyzeDiskFolder(root);
    assert.equal(result.ok, true);
    assert.equal(result.readOnly, true);
    assert.equal(result.totalBytes, 44);
    assert.equal(result.fileCount, 3);
    assert.equal(result.directoryCount, 2);
    assert.equal(result.topFolders[0].name, "Videolar");
    assert.equal(result.largestFiles[0].name, "clip.bin");
    assert.deepEqual(await fs.readFile(path.join(root, "root.dat")), before);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
