const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("midnight", {
  request: (name, argument) => ipcRenderer.invoke("request", name, argument),
  microphone: (chunk) => ipcRenderer.send("microphone", chunk),
  onMessage: (listener) => ipcRenderer.on("ui", (event, message) => listener(message)),
});
