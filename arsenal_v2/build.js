// Builds a shareable, obfuscated copy of the extension into the sibling
// folder ../arsenal_v2_obfuscated/.
//
// The readable files in this folder stay the source of truth. The build
// obfuscates every runtime .js, renames every file to an opaque hash, and
// rewrites every place that names a file (the manifest, importScripts, the
// executeScript file lists, the getURL/offscreen page strings, and the
// <script src> in each page) to match. Load the output folder as the
// unpacked extension when you share it; keep loading this folder while you
// work.
//
// Only manifest.json keeps its name: Chrome requires it. The manifest stays
// readable JSON, so a reader still sees the (now meaningless) entry-point
// file names plus the extension's name, description, and host permissions.
// Everything else ships under a hash.
//
// Obfuscation is Manifest V3 safe here: top-level names are left alone so
// the importScripts bundle (config.js + the worker's helpers) keeps sharing
// one scope, chrome.* API names are never touched, and no eval/Function is
// emitted (MV3's content security policy forbids them). String VALUES are
// preserved through the string-array encoding, so message actions and
// storage keys still match across the worker/page/injection boundaries.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const JavaScriptObfuscator = require("javascript-obfuscator");

const SRC = __dirname;
const OUT_NAME = "arsenal_v2_obfuscated";
const DIST = path.join(SRC, "..", OUT_NAME);

// Files whose functions are serialized and run inside the ticket page via
// chrome.scripting.executeScript({ func }). tab.js holds the inline inject
// arrows; the two waiting-room files are injected whole. A serialized
// function loses its module scope, so these must stay self-contained: no
// string-array decoder and no dead-code (both reach out to a module-level
// helper that is absent in the page). They still get local renaming,
// control-flow flattening, and number/string splitting, which are all
// within-function.
const INJECTED_JS = ["tab.js", "waiting_room_monitor.js", "waiting_room_clicker.js"];

// Files the browser loads whole (worker scripts, content scripts, page
// scripts). Self-contained by construction, so they take the full profile.
const FULL_JS = [
  "background.js",
  "config.js",
  "flow.js",
  "config_catcher.js",
  "page_steps.js",
  "start.js",
  "ring.js",
];

// Every .js the running extension loads.
const RUNTIME_JS = [...FULL_JS, ...INJECTED_JS];

// Non-code files. The manifest keeps its name but its body is rewritten; the
// pages are rewritten and renamed; the icon is copied and renamed.
const HTML_ASSETS = ["start.html", "ring.html"];
const BINARY_ASSETS = ["football_v2.png"];
const MANIFEST = "manifest.json";

// Every file that gets a hashed name. The manifest is deliberately absent.
const RENAMEABLE = [...RUNTIME_JS, ...HTML_ASSETS, ...BINARY_ASSETS];

// Dev-only, never shipped: the examples, the reference text, the editor
// config, the docs, and the old unused icon. (Anything not listed above.)

// A file's opaque output name: 10 hex of a salted hash of the original name,
// keeping the extension so loaders and content types still work. Derived from
// the name alone, so it is stable across builds (no needless churn) and the
// same source always maps to the same hash.
function hashedName(name) {
  const digest = crypto.createHash("sha256").update(`arsenal_v2::${name}`).digest("hex");
  return digest.slice(0, 10) + path.extname(name);
}

const RENAME = new Map(RENAMEABLE.map((name) => [name, hashedName(name)]));

// Rewrites every reference to a renamed file inside a text file's body. Each
// original name is matched only as a whole file token (not as a fragment of a
// longer word), with its own name replaced by its hash. Longer names are done
// first so no name is matched inside another.
function rewriteReferences(text) {
  let out = text;
  const byLength = [...RENAME.keys()].sort((a, b) => b.length - a.length);
  for (const name of byLength) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\w.])${escaped}(?![\\w])`, "g"), RENAME.get(name));
  }
  return out;
}

// renameGlobals stays false (the default): the worker concatenates config.js
// and its helpers into one global scope via importScripts, so a top-level
// name defined in one file and used in another must keep the same spelling.
// Local (in-function) names, strings, and control flow are still mangled.
//
// That shared scope is also why every file gets its own identifiersPrefix
// (set per file in optionsFor). The obfuscator's generated helpers -- above
// all the string-array function and its decoder -- would otherwise be named
// a/b in every file alike; once importScripts drops config.js, flow.js, and
// the worker into one scope, the later files' a/b clobber the worker's, and
// the worker's decoder starts reading another file's string array and
// returns the wrong strings (e.g. chrome[<garbage>].onClicked is undefined).
// A distinct prefix per file keeps the helpers from colliding.
//
// These options are shared by both profiles.
const BASE_OPTIONS = {
  target: "browser-no-eval", // MV3 CSP forbids eval/new Function.
  compact: true,
  renameGlobals: false,
  identifierNamesGenerator: "mangled",
  splitStrings: true,
  splitStringsChunkLength: 8,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.6,
  numbersToExpressions: true,
  simplify: true,
  transformObjectKeys: false, // keep message/config object shapes intact
  selfDefending: false, // uses Function(); banned under MV3 CSP
  debugProtection: false, // uses eval/Function; banned under MV3 CSP
};

// Full strength: hide string literals in a decoded array and sprinkle dead
// code. Only for files the browser loads whole.
const FULL_OPTIONS = {
  ...BASE_OPTIONS,
  stringArray: true,
  stringArrayEncoding: ["base64"],
  stringArrayThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.3,
};

// Injection-safe: everything in the base profile, but no string array and no
// dead code, so a function serialized into the page carries no reference to a
// module-level helper.
const INJECTED_OPTIONS = {
  ...BASE_OPTIONS,
  stringArray: false,
  deadCodeInjection: false,
};

// A unique, valid-identifier prefix per file, derived from its hashed name,
// so no two files share a generated-helper name in the importScripts scope.
function prefixFor(name) {
  return "_" + hashedName(name).replace(/\.[^.]+$/, "") + "_";
}

function optionsFor(name) {
  const profile = INJECTED_JS.includes(name) ? INJECTED_OPTIONS : FULL_OPTIONS;
  return { ...profile, identifiersPrefix: prefixFor(name) };
}

function rmDist() {
  fs.rmSync(DIST, { recursive: true, force: true });
}

// After the build, no original runtime file name may survive in any text
// output (the manifest keeps its own name, which is why it is exempt as a
// key, not as a value). A hit means a reference site was missed; fail loud
// rather than ship a broken package.
function assertNoLeakedNames(textOutputs) {
  const originals = [...RENAME.keys()];
  for (const { name, text } of textOutputs) {
    for (const original of originals) {
      if (new RegExp(`(?<![\\w.])${original.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(text)) {
        throw new Error(
          `${name} still names "${original}" after rewrite: a reference site was missed.`
        );
      }
    }
  }
}

// The worker's global scope: background.js plus everything its importScripts
// pulls in. These files are concatenated into one scope at load, so no
// generated helper (or any top-level function) may share a name across two of
// them -- that is the collision identifiersPrefix exists to prevent. The
// original extension already keeps its own top-level names disjoint here, so
// any shared name in the output is a generated-helper clash: fail loud.
const WORKER_SCOPE = [
  "background.js", "config.js", "waiting_room_monitor.js",
  "waiting_room_clicker.js", "tab.js", "flow.js",
];

function assertNoWorkerScopeCollision(textByOutputName) {
  const owner = new Map(); // function name -> the source file that declares it
  for (const src of WORKER_SCOPE) {
    const text = textByOutputName.get(RENAME.get(src));
    if (!text) continue; // a missing file (e.g. git-ignored config.js) is skipped
    const names = new Set(
      [...text.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1])
    );
    for (const name of names) {
      const prior = owner.get(name);
      if (prior && prior !== src) {
        throw new Error(
          `worker-scope collision: ${prior} and ${src} both declare function ${name}(). ` +
            "In the shared importScripts scope one clobbers the other. " +
            "Has identifiersPrefix been dropped from the obfuscator options?"
        );
      }
      owner.set(name, src);
    }
  }
}

function build() {
  rmDist();
  fs.mkdirSync(DIST, { recursive: true });

  const textOutputs = [];
  let obfuscated = 0;
  for (const name of RUNTIME_JS) {
    const from = path.join(SRC, name);
    if (!fs.existsSync(from)) {
      if (name === "config.js") {
        console.warn(
          `  ! config.js is missing (it is git-ignored). ${OUT_NAME}/ will not ` +
            "run until you add a real config.js and build again."
        );
        continue;
      }
      throw new Error(`missing runtime file: ${name}`);
    }
    const source = rewriteReferences(fs.readFileSync(from, "utf8"));
    const code = JavaScriptObfuscator.obfuscate(source, optionsFor(name)).getObfuscatedCode();
    const out = RENAME.get(name);
    fs.writeFileSync(path.join(DIST, out), code);
    textOutputs.push({ name: out, text: code });
    const profile = INJECTED_JS.includes(name) ? "injection-safe" : "full";
    console.log(`  obfuscated ${name} -> ${out} (${profile})`);
    obfuscated++;
  }

  // The manifest keeps its name; its body is rewritten to the hashes.
  const manifestText = rewriteReferences(fs.readFileSync(path.join(SRC, MANIFEST), "utf8"));
  fs.writeFileSync(path.join(DIST, MANIFEST), manifestText);
  textOutputs.push({ name: MANIFEST, text: manifestText });
  console.log(`  rewrote    ${MANIFEST}`);

  // The pages are rewritten (their <script src>) and renamed.
  for (const name of HTML_ASSETS) {
    const text = rewriteReferences(fs.readFileSync(path.join(SRC, name), "utf8"));
    const out = RENAME.get(name);
    fs.writeFileSync(path.join(DIST, out), text);
    textOutputs.push({ name: out, text });
    console.log(`  rewrote    ${name} -> ${out}`);
  }

  // The icon is binary: copy under its hashed name, nothing to rewrite.
  for (const name of BINARY_ASSETS) {
    const out = RENAME.get(name);
    fs.copyFileSync(path.join(SRC, name), path.join(DIST, out));
    console.log(`  copied     ${name} -> ${out}`);
  }

  assertNoLeakedNames(textOutputs);
  assertNoWorkerScopeCollision(new Map(textOutputs.map((o) => [o.name, o.text])));

  const assetCount = 1 + HTML_ASSETS.length + BINARY_ASSETS.length;
  console.log(
    `\nBuilt ${OUT_NAME}/: ${obfuscated} obfuscated, ${assetCount} assets, all names hashed (manifest.json excepted).`
  );
}

if (process.argv.includes("--clean")) {
  rmDist();
  console.log(`Removed ${OUT_NAME}/.`);
} else {
  build();
}
