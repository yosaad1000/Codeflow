export function createWebviewHtml(template, webview, extensionUri, Uri, nonce) {
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}' ${webview.cspSource}`,
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return template
    .replace("__CSP__", csp)
    .replace("__STYLES_URI__", webview.asWebviewUri(Uri.joinPath(extensionUri, "styles.css")))
    .replace("__APP_URI__", webview.asWebviewUri(Uri.joinPath(extensionUri, "app.js")))
    .replace("__NONCE__", nonce);
}
