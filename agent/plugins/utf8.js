// Windows PowerShell prints in the console code page, which breaks accents.
const UTF8 = "[Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new(); ";

export default {
  id: "midnight.utf8",
  async setup(ctx) {
    await ctx.shell.hook("create.before", (event) => {
      event.command = UTF8 + event.command;
    });
  },
};
