// Saves the settings of this computer, with the keys, in the file the app imports.
// Usage: npm run export-settings [-- <file>]. The keys are readable in the file.

import fs from "node:fs";
import path from "node:path";
import { app, safeStorage } from "electron";
import { Settings } from "../src/main/settings.js";

const userData = path.join(app.getPath("appData"), "Midnight APX");
app.setPath("userData", userData);
// A top-level await here would hold back the ready event forever.
app.whenReady().then(() => {
  const settings = new Settings(path.join(userData, "settings.json"), {
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, "base64")),
  });
  const file = process.argv[2]?.endsWith(".json")
    ? path.resolve(process.argv[2])
    : path.join(app.getPath("documents"), "Midnight APX - minhas configurações.json");
  const content = settings.export({ withKeys: true });
  fs.writeFileSync(file, JSON.stringify(content, null, 2));
  console.log(`${Object.keys(content.values).length} configurações e ${Object.keys(content.keys).length} chaves em ${file}`);
  app.quit();
});
