#!/usr/bin/env node
/**
 * Persistent single-process Remotion batch renderer.
 *
 * Bundles `src/index.ts` ONCE (with `symlinkPublicDir: true`), opens ONE Chromium /
 * chrome-headless-shell browser instance, and renders all uncached scenes + cover still
 * in sequence — eliminating N-times cold `npx` + Webpack + browser startup overhead.
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(__dirname, "..");
const req = createRequire(path.join(STUDIO_DIR, "package.json"));

const { bundle } = req("@remotion/bundler");
const {
  ensureBrowser,
  openBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} = req("@remotion/renderer");

function emitEvent(event) {
  process.stdout.write(`@@REMOTION_EVENT ${JSON.stringify(event)}\n`);
}

function logInfo(msg) {
  process.stdout.write(`${msg}\n`);
}

function ensurePublicLink(bundleDir, publicDir) {
  if (!fs.existsSync(publicDir) || process.platform === "win32") {
    return true;
  }
  const linkPath = path.join(bundleDir, "public");
  try {
    const targetReal = fs.realpathSync(publicDir);
    if (fs.existsSync(linkPath) && fs.realpathSync(linkPath) === targetReal) {
      return true;
    }
  } catch {
    // Broken link or moved directory; recreate symlink below
  }
  try {
    fs.rmSync(linkPath, { recursive: true, force: true });
    fs.symlinkSync(publicDir, linkPath);
    return true;
  } catch {
    return false;
  }
}

function pruneOldBundles(cacheRoot, keepDirName, maxKeep = 2) {
  try {
    const entries = fs
      .readdirSync(cacheRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith("bundle_") && d.name !== keepDirName)
      .map((d) => {
        const full = path.join(cacheRoot, d.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {
          // ignore
        }
        return { name: d.name, full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const old of entries.slice(Math.max(0, maxKeep - 1))) {
      fs.rmSync(old.full, { recursive: true, force: true });
    }
  } catch {
    // Non-fatal cache pruning
  }
}

async function resolveOrBuildBundle({ entryPoint, publicDir, bundleCacheDir, jobCount }) {
  const tBundle0 = performance.now();
  if (bundleCacheDir) {
    const resolvedCache = path.resolve(bundleCacheDir);
    const hasJs = fs.existsSync(path.join(resolvedCache, "bundle.js"));
    const hasHtml = fs.existsSync(path.join(resolvedCache, "index.html"));
    if (hasJs && hasHtml && ensurePublicLink(resolvedCache, publicDir)) {
      logInfo(
        `[BatchWorker] Reusing cached bundle (${path.basename(resolvedCache)}) for ${jobCount} job(s) in ${(
          (performance.now() - tBundle0) /
          1000
        ).toFixed(2)}s`
      );
      return resolvedCache;
    }

    const cacheRoot = path.dirname(resolvedCache);
    fs.mkdirSync(cacheRoot, { recursive: true });
    const stagingDir = path.join(
      cacheRoot,
      `.staging_${process.pid}_${Date.now().toString(36)}`
    );
    logInfo(
      `[BatchWorker] Bundling ${path.relative(STUDIO_DIR, entryPoint)} into disk cache (${path.basename(resolvedCache)}) for ${jobCount} job(s)...`
    );
    try {
      await bundle({
        entryPoint,
        publicDir,
        outDir: stagingDir,
        symlinkPublicDir: true,
        enableCaching: true,
      });
      if (fs.existsSync(resolvedCache)) {
        fs.rmSync(resolvedCache, { recursive: true, force: true });
      }
      fs.renameSync(stagingDir, resolvedCache);
      pruneOldBundles(cacheRoot, path.basename(resolvedCache), 2);
      logInfo(
        `[BatchWorker] Bundle cached in ${((performance.now() - tBundle0) / 1000).toFixed(2)}s`
      );
      return resolvedCache;
    } catch (err) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw err;
    }
  }

  logInfo(
    `[BatchWorker] Bundling ${path.relative(STUDIO_DIR, entryPoint)} once for ${jobCount} job(s)...`
  );
  const serveUrl = await bundle({
    entryPoint,
    publicDir,
    symlinkPublicDir: true,
    enableCaching: true,
  });
  logInfo(`[BatchWorker] Bundle ready in ${((performance.now() - tBundle0) / 1000).toFixed(2)}s`);
  return serveUrl;
}

async function main() {
  const manifestPath = process.argv[2];
  if (!manifestPath) {
    throw new Error("Usage: node scripts/batch_render.mjs <manifest.json>");
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const jobs = Array.isArray(manifest.jobs) ? manifest.jobs : [];
  if (jobs.length === 0) {
    emitEvent({ type: "batch_done", total: 0 });
    return;
  }

  const entryPoint = path.resolve(STUDIO_DIR, manifest.entryPoint || "src/index.ts");
  const publicDir = path.resolve(STUDIO_DIR, manifest.publicDir || "public");
  const bundleCacheDir = manifest.bundleCacheDir ? String(manifest.bundleCacheDir) : null;
  const concurrency = Math.max(1, Number(manifest.concurrency || 4));
  const timeoutInMilliseconds = Math.max(15000, Number(manifest.timeoutInMilliseconds || 90000));
  const browserExecutable = manifest.browserExecutable || null;
  const videoOpts = manifest.videoOptions || {};

  const serveUrl = await resolveOrBuildBundle({
    entryPoint,
    publicDir,
    bundleCacheDir,
    jobCount: jobs.length,
  });

  const tBrowser0 = performance.now();
  const browserOpts = browserExecutable
    ? { browserExecutable }
    : { chromeMode: "headless-shell" };
  if (!browserExecutable) {
    await ensureBrowser({ chromeMode: "headless-shell" });
  }
  const browser = await openBrowser("chrome", browserOpts);
  logInfo(
    `[BatchWorker] Browser ready (${browserExecutable ? "custom" : "headless-shell"}) in ${((performance.now() - tBrowser0) / 1000).toFixed(2)}s`
  );

  try {
    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i];
      const jobId = String(job.id || `job_${i}`);
      const kind = job.kind || "media";
      const compositionId = String(job.compositionId || "ExplainerScene");
      const inputProps = job.propsFile
        ? JSON.parse(fs.readFileSync(job.propsFile, "utf8"))
        : (job.inputProps || {});
      const outPath = String(job.outputLocation);
      const finalPath = job.finalOutputLocation ? String(job.finalOutputLocation) : null;

      emitEvent({ type: "job_start", index: i, total: jobs.length, id: jobId, kind });
      const tJob0 = performance.now();

      const composition = await selectComposition({
        serveUrl,
        id: compositionId,
        inputProps,
        puppeteerInstance: browser,
        timeoutInMilliseconds,
      });

      if (kind === "still") {
        await renderStill({
          composition,
          serveUrl,
          puppeteerInstance: browser,
          inputProps,
          output: outPath,
          frame: Number(job.frame || 0),
          imageFormat: job.imageFormat || "jpeg",
          jpegQuality: Number(job.jpegQuality || 92),
          timeoutInMilliseconds,
          overwrite: true,
        });
      } else {
        const renderOpts = {
          composition,
          serveUrl,
          puppeteerInstance: browser,
          inputProps,
          outputLocation: outPath,
          codec: videoOpts.codec || "h264",
          pixelFormat: videoOpts.pixelFormat || "yuv420p",
          imageFormat: videoOpts.imageFormat || "jpeg",
          jpegQuality: Number(videoOpts.jpegQuality || 92),
          colorSpace: videoOpts.colorSpace || "bt709",
          muted: videoOpts.muted !== false,
          concurrency,
          timeoutInMilliseconds,
          overwrite: true,
        };
        if (videoOpts.hardwareAcceleration) {
          renderOpts.hardwareAcceleration = videoOpts.hardwareAcceleration;
          if (videoOpts.videoBitrate) {
            renderOpts.videoBitrate = String(videoOpts.videoBitrate);
          }
        } else {
          if (videoOpts.x264Preset) {
            renderOpts.x264Preset = String(videoOpts.x264Preset);
          }
          if (videoOpts.crf !== undefined && videoOpts.crf !== null) {
            renderOpts.crf = Number(videoOpts.crf);
          }
        }

        let lastPct = -10;
        renderOpts.onProgress = ({ progress }) => {
          const pct = Math.floor(progress * 100);
          if (pct >= lastPct + 25 || pct === 100) {
            lastPct = pct;
            emitEvent({ type: "job_progress", index: i, id: jobId, percent: pct });
          }
        };
        await renderMedia(renderOpts);
      }

      if (finalPath && finalPath !== outPath) {
        fs.mkdirSync(path.dirname(finalPath), { recursive: true });
        fs.renameSync(outPath, finalPath);
      }
      const elapsedSec = (performance.now() - tJob0) / 1000;
      const frames = kind === "still" ? 1 : Number(composition.durationInFrames || 0);
      const fps = kind === "still" ? 0 : (elapsedSec > 0 ? frames / elapsedSec : 0);
      logInfo(
        `[BatchWorker] Done ${i + 1}/${jobs.length} (${jobId}): ${elapsedSec.toFixed(2)}s` +
          (kind === "media" ? ` (${frames}f, ${fps.toFixed(1)} fps)` : "")
      );
      emitEvent({
        type: "job_done",
        index: i,
        total: jobs.length,
        id: jobId,
        kind,
        elapsedSec: Number(elapsedSec.toFixed(2)),
        frames,
      });
    }
    emitEvent({ type: "batch_done", total: jobs.length });
  } finally {
    try {
      await browser.close({ silent: true });
    } catch {
      // ignore close errors
    }
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    process.stderr.write(`[BatchWorker] FATAL: ${err && err.stack ? err.stack : String(err)}\n`);
    process.exit(1);
  });
