"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_ENTRIES = 30000;
const MAX_DEPTH = 12;
const MAX_LARGEST_FILES = 15;
const SKIP_NAMES = new Set(["node_modules", ".git", "System Volume Information", "$Recycle.Bin"]);

function formatEntry(name, fullPath, bytes) {
  return { name, path: fullPath, bytes: Number(bytes) || 0 };
}

async function analyzeDiskFolder(rootPath) {
  const root = path.resolve(String(rootPath || ""));
  const rootStat = await fs.stat(root);
  if (!rootStat.isDirectory()) throw new Error("Seçilen konum bir klasör değil.");

  let totalBytes = 0;
  let fileCount = 0;
  let directoryCount = 0;
  let skippedCount = 0;
  let visitedEntries = 0;
  let truncated = false;
  const largestFiles = [];
  const topFolders = [];

  async function walk(directory, depth, aggregate) {
    if (depth > MAX_DEPTH || visitedEntries >= MAX_ENTRIES) {
      truncated = true;
      return 0;
    }
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      skippedCount += 1;
      return 0;
    }

    let directoryBytes = 0;
    for (const entry of entries) {
      if (visitedEntries >= MAX_ENTRIES) {
        truncated = true;
        break;
      }
      visitedEntries += 1;
      if (SKIP_NAMES.has(entry.name)) {
        skippedCount += 1;
        continue;
      }
      const fullPath = path.join(directory, entry.name);
      try {
        const stat = await fs.lstat(fullPath);
        if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
          skippedCount += 1;
          continue;
        }
        if (stat.isDirectory()) {
          directoryCount += 1;
          const childBytes = await walk(fullPath, depth + 1, false);
          directoryBytes += childBytes;
          if (aggregate) topFolders.push(formatEntry(entry.name, fullPath, childBytes));
        } else if (stat.isFile()) {
          fileCount += 1;
          const bytes = Number(stat.size) || 0;
          totalBytes += bytes;
          directoryBytes += bytes;
          largestFiles.push(formatEntry(entry.name, fullPath, bytes));
          if (largestFiles.length > MAX_LARGEST_FILES * 3) {
            largestFiles.sort((a, b) => b.bytes - a.bytes);
            largestFiles.length = MAX_LARGEST_FILES;
          }
        }
      } catch {
        skippedCount += 1;
      }
    }
    return directoryBytes;
  }

  await walk(root, 0, true);
  largestFiles.sort((a, b) => b.bytes - a.bytes);
  topFolders.sort((a, b) => b.bytes - a.bytes);
  return {
    ok: true,
    root,
    totalBytes,
    fileCount,
    directoryCount,
    skippedCount,
    scannedEntries: visitedEntries,
    truncated,
    topFolders: topFolders.slice(0, 20),
    largestFiles: largestFiles.slice(0, MAX_LARGEST_FILES),
    readOnly: true,
    completedAt: new Date().toISOString()
  };
}

module.exports = analyzeDiskFolder;
