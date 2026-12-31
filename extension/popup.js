const MESSAGES = {
  online: "Conectado",
  offline: "Abra o aplicativo Midnight APX",
  unpaired: "Abra o aplicativo uma vez para parear",
  paused: "Controle pausado",
  replaced: "Em uso em outro perfil do Chrome",
};

const label = document.querySelector("#status");
const enabled = document.querySelector("#enabled");

function show(status) {
  document.body.dataset.status = status;
  label.textContent = MESSAGES[status];
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "status") show(message.status);
});
enabled.addEventListener("change", () => {
  chrome.runtime.sendMessage({ type: "set-enabled", enabled: enabled.checked });
});

enabled.checked = (await chrome.storage.local.get({ enabled: true })).enabled;
show((await chrome.runtime.sendMessage({ type: "get-status" })).status);
