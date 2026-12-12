// Takes a picture of the demo VS Code's own window through its debugging port, whatever is in front of it on the screen.
import { writeFileSync } from "node:fs";

/** Saves the window of the VS Code listening on `port` as a PNG. */
export async function screenshot(port, file) {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = pages.find((p) => p.type === "page" && /workbench/.test(p.url));
  if (!page) throw new Error("the demo VS Code's window wasn't found");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((socket.onopen = ok), (socket.onerror = () => fail(new Error("no connection to the window")))));
  let id = 0;
  const ask = (method, params = {}) =>
    new Promise((ok, fail) => {
      const mine = ++id;
      socket.addEventListener("message", (m) => {
        const r = JSON.parse(m.data);
        if (r.id === mine) r.error ? fail(new Error(r.error.message)) : ok(r.result);
      });
      socket.send(JSON.stringify({ id: mine, method, params }));
    });
  const { data } = await ask("Page.captureScreenshot", { format: "png" });
  socket.close();
  writeFileSync(file, Buffer.from(data, "base64"));
}
