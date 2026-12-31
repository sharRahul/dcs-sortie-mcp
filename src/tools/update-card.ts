/** Self-contained MCP App. The host mediates every call. No network or filesystem access in the card. */
export const updateUri = "ui://dcs-sortie/update-v1.html";
export const updateMime = "text/html;profile=mcp-app";
export const updateHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>DCS Sortie MCP updates</title>
<style>
  :root{color-scheme:light dark;font:14px/1.5 system-ui}
  body{margin:0;padding:16px;overflow-wrap:anywhere}
  strong{font-size:16px} p{margin:6px 0;white-space:pre-line}
  button{margin-top:8px;padding:10px 16px;border:0;border-radius:8px;background:#116649;color:white;font:inherit;font-weight:600;cursor:pointer}
  button:disabled{opacity:.65;cursor:wait}
</style></head>
<body><strong>DCS Sortie MCP</strong>
<p role="status">Ask your assistant to check for updates.</p>
<button type="button" hidden></button>
<script>
const button = document.querySelector("button"), statusLine = document.querySelector("p");
const send = data => parent.postMessage({jsonrpc:"2.0", ...data}, "*");
let started = false, submitted = false;
function render(result, preview) {
  const data = result?.structuredContent;
  statusLine.textContent = data?.message || result?.content?.[0]?.text || "Ask your assistant to check the update status.";
  button.hidden = true;
  if (preview && !result?.isError && data?.status === "not_confirmed") {
    const install = data.kind === "package";
    statusLine.textContent = "Installed " + data.current + " · Available " + data.latest;
    button.textContent = install ? "Update server" : data.kind === "plugin" ? "Download ChatGPT update" : "Download Claude update";
    button.hidden = false;
  }
}
window.addEventListener("message", event => {
  const msg = event.data;
  if (event.source !== parent || msg?.jsonrpc !== "2.0") return;
  if (msg.id === 1 && msg.result && !started) {
    started = true;
    send({method:"ui/notifications/initialized", params:{}});
  } else if (started && !submitted && msg.method === "ui/notifications/tool-result") {
    render(msg.params, true);
  } else if (submitted && msg.id === 2) {
    render(msg.result, false);
    if (msg.error) statusLine.textContent = "Update request declined or unavailable. Ask your assistant to update DCS Sortie MCP.";
  }
});
button.onclick = () => {
  if (button.hidden || submitted) return;
  submitted = true;
  button.disabled = true;
  statusLine.textContent = "Waiting for the server. Confirm in your app if prompted.";
  send({id:2, method:"tools/call", params:{name:"dcs_update_server", arguments:{confirm:true}}});
};
send({id:1, method:"ui/initialize", params:{protocolVersion:"2026-01-26", appInfo:{name:"DCS Sortie MCP updates",version:"1.0.0"}, appCapabilities:{}}});
</script></body></html>`;
