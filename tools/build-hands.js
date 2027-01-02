// Compiles native/Hands.cs with the compiler that ships with Windows.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const framework = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319");
const libraries = ["UIAutomationClient.dll", "UIAutomationTypes.dll", "WindowsBase.dll"].map((name) => path.join(framework, "WPF", name));

fs.mkdirSync(path.join(root, "vendor"), { recursive: true });
execFileSync(
  path.join(framework, "csc.exe"),
  [
    "/nologo",
    "/optimize",
    "/codepage:65001",
    "/target:exe",
    `/out:${path.join(root, "vendor", "midnight-hands.exe")}`,
    `/win32icon:${path.join(root, "assets", "icon.ico")}`,
    "/r:System.Web.Extensions.dll",
    "/r:Microsoft.CSharp.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.Drawing.dll",
    // Media controls of Windows 10 and later.
    "/r:System.Runtime.dll",
    ...["Foundation", "Media"].map((name) => `/r:${path.join(process.env.SystemRoot, "System32", "WinMetadata", `Windows.${name}.winmd`)}`),
    ...libraries.map((file) => `/r:${file}`),
    path.join(root, "native", "Hands.cs"),
  ],
  { stdio: "inherit" },
);
