"use strict";
const release = window.HITCHHIKE_RELEASE || {};
const download = document.getElementById("download-apk");
const rawUrl = String(release.apkUrl || "").trim();
let apk;
try {
  const parsed = new URL(rawUrl, window.location.href);
  if (rawUrl && ["https:", "http:", "file:"].includes(parsed.protocol) && /\.apk$/i.test(parsed.pathname) && (!/^http:/i.test(parsed.protocol) || ["localhost", "127.0.0.1"].includes(parsed.hostname))) apk = parsed;
} catch { /* Sem uma URL válida, preserva o estado indisponível. */ }
if (apk) {
  download.href = apk.href;
  download.hidden = false;
  document.getElementById("unavailable").hidden = true;
  document.getElementById("release-status").textContent = "Disponível para download";
  document.getElementById("release-description").textContent = "O aplicativo está pronto para baixar. Veja as instruções de instalação antes de abrir o arquivo.";
  document.getElementById("release-details").textContent = [release.version && `Versão ${release.version}`, release.size, release.updatedAt && `Atualizado em ${release.updatedAt}`, "Android · APK"].filter(Boolean).join(" • ");
  download.addEventListener("click", () => { document.getElementById("download-feedback").textContent = "Download solicitado. Confira os downloads do seu navegador."; });
}
document.getElementById("year").textContent = new Date().getFullYear();
