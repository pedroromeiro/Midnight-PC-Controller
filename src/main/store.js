import fs from "node:fs";
import path from "node:path";

export function createStore(file) {
  let values = {};
  try {
    values = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  return {
    get: (key, fallback = null) => values[key] ?? fallback,
    set(key, value) {
      values[key] = value;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(values, null, 2));
    },
  };
}
