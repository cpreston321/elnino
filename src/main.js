//#region Errors
window.onerror = function (message, source, line, column, error) {
  let msg = message;

  if (error && error.stack) {
    msg += `\n${error.stack}`;
  } else {
    msg += `\n@${source}:${line}:${column}`;
  }

  logger.error(msg);
  return true;
};

window.onunhandledrejection = function (event) {
  const err = event.reason;

  let msg = err && err.message ? err.message : String(err);

  if (err && err.stack) {
    msg += `\n${err.stack}`;
  }

  logger.error(msg);
};
//#endregion

//#region Loader
const LOAD_TIMEOUT_MS = 15000;
const CACHE_TAG = String(Date.now());

// Base URL for the rest of the src/ chain. Derived from where main.js itself
// was loaded from, so if index.html fell back to the GitHub Pages copy of
// main.js, its dependencies are pulled from the same origin rather than from
// the (possibly broken) host the page is served on.
const CHAIN_BASE = (function () {
  const self = document.currentScript && document.currentScript.src;
  // Strip the trailing "src/main.js" (and any query string) to get the root
  // that contains the src/ directory.
  const m = self && self.match(/^(.*\/)src\/main\.js(?:\?.*)?$/);
  return m ? m[1] : '';
})();

function load_script(src) {
  if (CHAIN_BASE && src.indexOf('://') === -1) {
    src = CHAIN_BASE + src;
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timeout loading script: ${src}`));
    }, LOAD_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      script.remove();
    }

    script.src = src.includes('?') ? src : `${src}?v=${CACHE_TAG}`;
    script.onload = () => {
      cleanup();
      resolve();
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(`Failed to load script: ${src}`));
    };

    document.head.appendChild(script);
  });
}
//#endregion

//#region Payload Install
// Auto-install the latest release payload from GitHub if not already present.
// Each entry resolves its download URL at runtime via the GitHub releases API,
// so a new release is picked up without editing this file.
const PAYLOADS = [
  {
    name: 'payload manager',
    repo: 'BreadJS/elnino',
    branch: 'main',
    asset: null, // not a release: fetch the repo copy directly
    path: 'payloads/pldmgr_v0.6.6.elf',
    local: 'payloads/pldmgr_v0.6.6.elf',
    filename: 'pldmgr_v0.6.6.elf',
  },
  {
    name: 'kstuff-ng',
    repo: 'EchoStretch/kstuff-ng',
    asset: 'kstuff.elf',
    local: 'payloads/kstuff.elf',
    filename: 'kstuff.elf',
  },
  {
    name: 'ShadowMountPlus',
    repo: 'drakmor/ShadowMountPlus',
    asset: 'shadowmountplus.elf',
    local: 'payloads/shadowmountplus.elf',
    filename: 'shadowmountplus.elf',
  },
  {
    name: 'nanoDNS',
    repo: 'drakmor/nanoDNS',
    asset: 'nanodns.elf',
    local: 'payloads/nanodns.elf',
    filename: 'nanodns.elf',
  },
  {
    name: 'ftpsrv',
    repo: 'ps5-payload-dev/ftpsrv',
    asset: 'ftpsrv-ps5.elf',
    local: 'payloads/ftpsrv-ps5.elf',
    filename: 'ftpsrv-ps5.elf',
  },
];

async function payload_download_url(payload) {
  if (payload.asset === null) return `https://raw.githubusercontent.com/${payload.repo}/${payload.branch}/${payload.path}`;
  const response = await fetch(`https://api.github.com/repos/${payload.repo}/releases/latest`);
  if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);
  const release = await response.json();
  const asset = (release.assets || []).find((a) => a.name === payload.asset);
  if (!asset) throw new Error(`no ${payload.asset} in release ${release.tag_name}`);
  return asset.browser_download_url;
}

async function ensure_payload(payload) {
  // Check if the payload already exists locally.
  try {
    const response = await fetch(payload.local);
    if (response.ok) {
      logger.info(`${payload.name} installed.`);
      return true;
    }
  } catch (e) {
    // Not found locally, will fetch from GitHub below.
  }

  logger.info(`Fetching ${payload.name} from GitHub...`);
  try {
    const url = await payload_download_url(payload);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();

    // Save via a download link (browser will cache it for future loads).
    const object_url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = object_url;
    a.download = payload.filename;
    a.click();
    URL.revokeObjectURL(object_url);

    logger.info(`${payload.name} downloaded from GitHub.`);
    return true;
  } catch (e) {
    logger.error(`Failed to fetch ${payload.name}: ` + e.message);
    return false;
  }
}

async function ensure_all_payloads() {
  const results = await Promise.all(PAYLOADS.map(ensure_payload));
  if (results.every(Boolean)) logger.info('All payloads installed.');
  return results.every(Boolean);
}
//#endregion

//#region Bootstrap
async function main() {
  await load_script('src/core.js');
  logger.init();

  version.init();

  await load_script('src/firmware/supported.js');

  if (version.console !== 5) throw new Error(`Unsupported console ${version.console}`);

  // Autodetect firmware, show it under the brand, and gate on the supported list.
  const fw_supported =
    typeof SUPPORTED_FIRMWARES !== 'undefined' && SUPPORTED_FIRMWARES.indexOf(FW_VERSION) !== -1;
  show_firmware(FW_VERSION, fw_supported);

  if (!fw_supported) {
    const list =
      typeof SUPPORTED_FIRMWARES !== 'undefined' ? SUPPORTED_FIRMWARES.join(', ') : '(none)';
    logger.info(`Firmware ${FW_VERSION} is not supported by ElNino.`);
    logger.info(`Supported firmwares: ${list}.`);
    set_status('Unsupported firmware');
    return;
  }

  logger.info(`Detected PS5 firmware ${FW_VERSION} — supported.`);

  await ensure_all_payloads();

  await load_script(`src/firmware/offsets/${FW_VERSION}.js`);
  if (typeof OFFSETS === 'undefined' || OFFSETS.firmware !== FW_VERSION) {
    throw new Error(`Offsets do not match firmware ${FW_VERSION}`);
  }
  if (OFFSETS.calibrated === false) {
    logger.info(`offsets: placeholder values for ${FW_VERSION}`);
  }
  await load_script(`src/firmware/calibration/${FW_VERSION}.js`);
  if (typeof GEOMETRY === 'undefined' || GEOMETRY.firmware !== FW_VERSION) {
    throw new Error(`Calibration does not match firmware ${FW_VERSION}`);
  }
  if (!GEOMETRY.calibrated) {
    logger.info(`geometry: placeholder values for ${FW_VERSION}`);
  }
  await load_script('src/firmware/impl.js');
  await load_script('src/webkit/arw.js');
  const bootScript = /(?:\?|&)(?:full|debug|slow)=1\b/.test(window.location.search)
 ? 'src/native/boot.original.js'
 : 'src/native/boot.fast.js';
 await load_script(bootScript);
  await load_script('src/native/rop.js');
  await load_script('src/native/call.js');
  await load_script('src/native/arena.js');
  await load_script('src/userland.js');
  await load_script('src/webkit/fontranges-entry.js');

  const result = await fontranges_main();

  if (!result.ok) {
    logger.error(`verdict: ${result.verdict}`);
    return;
  }

  show_success();
  logger.info(`pid = ${result.verdict}`);
}
//#endregion

//#region Firmware UI
// Shows the autodetected firmware under the brand line and colours it by support.
function show_firmware(fw, supported) {
  try {
    const el = document.getElementById('fw-detect');
    if (!el) return;
    el.textContent = `PS5 firmware ${fw} — ${supported ? 'supported' : 'not supported'}`;
    el.classList.remove('fw-ok', 'fw-bad');
    el.classList.add(supported ? 'fw-ok' : 'fw-bad');
    el.hidden = false;
  } catch (ignore) {}
}

// Updates the console status pill (e.g. "Ready" -> "Unsupported firmware").
function set_status(text) {
  try {
    const t = document.getElementById('status-text');
    if (t) t.textContent = text;
  } catch (ignore) {}
}

// Shown once when the chain succeeds: a success banner at the bottom (the green
// twin of the red restart banner) telling the user the jailbreak is done.
function show_success() {
  try {
    const el = document.getElementById('success-banner');
    if (el) {
      el.innerHTML =
        '\uD83C\uDFC4 <strong>Jailbreak complete!</strong> ElNino rode the wave all the way in &mdash; your PS5 is yours now. Go have some fun. \uD83E\uDD19';
      el.hidden = false;
    }
    set_status('Jailbroken');
  } catch (ignore) {}
}
//#endregion

main().catch((error) => logger.error((error && error.stack) || error));
