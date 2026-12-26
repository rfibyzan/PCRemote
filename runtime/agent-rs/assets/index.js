// PC Remote up to 1.7 ran on Node and only accepts an update that has this file. The
// agent itself is pcremote-agent.exe; this starts it for a launcher from that time.
const { spawn } = require("node:child_process");
const agent = spawn(require("node:path").join(__dirname, "../pcremote-agent.exe"), { stdio: "inherit", windowsHide: true });
agent.on("exit", (code) => process.exit(code ?? 1));
agent.on("error", () => process.exit(1));
