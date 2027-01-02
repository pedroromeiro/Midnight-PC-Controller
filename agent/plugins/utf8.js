// Windows PowerShell prints in the console code page, which breaks accents.
const UTF8 = "[Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new(); ";
// Mouse and keyboard automation belongs to the pc_* tools, never to PowerShell.
const GUI_HACK = /\b(?:SendInput|SetCursorPos|mouse_event|keybd_event|SendKeys|SetForegroundWindow|ShowWindow|BlockInput|GetForegroundWindow)\b|user32\.dll/i;
const REFUSE = "Write-Output 'Nao use shell para clicar, focar janelas ou simular mouse e teclado. Use pc_do, pc_read ou pc_point.'; exit 1";

export default {
  id: "midnight.utf8",
  async setup(ctx) {
    await ctx.shell.hook("create.before", (event) => {
      event.command = GUI_HACK.test(event.command) ? REFUSE : UTF8 + event.command;
    });
  },
};
