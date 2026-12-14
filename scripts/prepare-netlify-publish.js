#!/usr/bin/env node
/**
 * Build a clean static publish directory (`dist/`) for Netlify Edge CDN.
 * Only explicit public web files are copied; backend code (`server.js`, `lib/`,
 * `netlify/`, `scripts/`), secrets/certs (`cert.pfx`, `.env*`), and local data
 * (`data/`, `uploads/`) are never published as static assets.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const PUBLIC_FILES = [
  'index.html',
  'cai-dat-app.html',
  'cam.html',
  'mobile-cam.html',
  'plickers-mobile.html',
  'manifest.json',
  'sw.js',
  'app.css',
  'logo.png',
  'real_classroom.png',
  'app.js',
  'database.js',
  'render_views.js',
  'ai_teaching_tools.js',
  'proctor_camera_ai.js',
  'proctor_voice_data.js',
  'ai_answer_detector.js'
];

const PUBLIC_DIRS = ['assets'];

function copyDirRecursive(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      count++;
    }
  }
  return count;
}

function main() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  let copiedFiles = 0;
  for (const relPath of PUBLIC_FILES) {
    const src = path.join(ROOT_DIR, relPath);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required public asset: ${relPath}`);
    }
    const dest = path.join(DIST_DIR, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    copiedFiles++;
  }

  for (const relDir of PUBLIC_DIRS) {
    const src = path.join(ROOT_DIR, relDir);
    if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
      copiedFiles += copyDirRecursive(src, path.join(DIST_DIR, relDir));
    }
  }

  console.log(`[prepare-netlify-publish] Built dist/ cleanly with ${copiedFiles} public files.`);
}

if (require.main === module) {
  main();
}

module.exports = { PUBLIC_FILES, PUBLIC_DIRS, main };
