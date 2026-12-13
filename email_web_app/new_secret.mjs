// Makes a new shared secret, writes it into config.js, and puts it on the
// clipboard so that you can paste it into the web app's script property.
// It prints nothing of the secret. Usage: node email_web_app/new_secret.mjs
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const configPath = new URL("../config.js", import.meta.url);
const config = fs.readFileSync(configPath, "utf8");
const pattern = /const SHARED_SECRET = "[^"]*";/;
if (!pattern.test(config)) {
  console.error("config.js holds no SHARED_SECRET line; nothing was changed.");
  process.exit(1);
}

const secret = randomBytes(32).toString("hex");
fs.writeFileSync(configPath, config.replace(pattern, `const SHARED_SECRET = "${secret}";`));
execFileSync("pbcopy", { input: secret });
console.log("A new secret is in config.js and on the clipboard. Paste it as the value of SHARED_SECRET.");
