import fs from "node:fs";
import { Config } from "@remotion/cli/config";

// Use JPEG (quality 92) instead of lossless PNG for non-alpha yuv420p renders;
// Remotion's v3 chrome-headless-shell bypasses image encoding via shared memory.
Config.setVideoImageFormat("jpeg");
Config.setJpegQuality(92);
Config.setOverwriteOutput(true);

// Honor explicit browser overrides; otherwise allow Remotion's v3 chrome-headless-shell
// (with zero-copy POSIX shared-memory frame capture) instead of forcing stock Chrome.
const explicitBrowser = (process.env.STUDIO_REMOTION_BROWSER || "").trim();
if (explicitBrowser && fs.existsSync(explicitBrowser)) {
  Config.setBrowserExecutable(explicitBrowser);
} else if (["1", "true", "yes"].includes((process.env.STUDIO_REMOTION_USE_SYSTEM_CHROME || "").trim().toLowerCase())) {
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(macChrome)) {
    Config.setBrowserExecutable(macChrome);
  }
}
