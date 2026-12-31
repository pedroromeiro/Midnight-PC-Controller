import fs from "node:fs";
import path from "node:path";

export function createStore(file) {
  let values = {};
  try {
    values = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  return {
    get: (key, fallback = null) => values[key] ?? fallback,
    entries: () => Object.entries(values),
    set(key, value) {
      if (value === undefined || value === null) delete values[key];
      else values[key] = value;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // A crash in the middle of a write must not lose the saved keys.
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(values, null, 2));
      fs.renameSync(`${file}.tmp`, file);
    },
  };
}
