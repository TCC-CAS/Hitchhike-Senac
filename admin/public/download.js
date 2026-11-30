'use strict';
(async () => {
  const status = document.getElementById('artifact-status');
  try {
    const response = await fetch('/downloads/apresentacao.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('indisponivel');
    const arquivo = await response.json();
    if (!/^[a-f0-9]{64}$/i.test(arquivo.sha256) || !Number.isSafeInteger(arquivo.bytes) || arquivo.bytes <= 0
      || arquivo.backend !== 'https://hitchihikeadm.up.railway.app'
      || arquivo.pagamentosFicticios !== true) throw new Error('invalido');
    document.getElementById('sha256').textContent = arquivo.sha256;
    status.textContent = `Android 7+ · ${(arquivo.bytes / 1048576).toFixed(1).replace('.', ',')} MB · Versão ${arquivo.versao}`;
    document.getElementById('download').removeAttribute('aria-disabled');
  } catch {
    status.textContent = 'Download em preparação. Tente novamente mais tarde.';
  }
})();
