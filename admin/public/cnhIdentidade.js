export function normalizarNomeIdentidade(nome) {
  if (typeof nome !== 'string') return '';
  return nome
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function omiteNomesIntermediarios(a, b) {
  const [curto, longo] = a.length < b.length ? [a, b] : [b, a];
  if (curto.length < 2 || curto.length === longo.length || curto[0] !== longo[0] || curto.at(-1) !== longo.at(-1)) {
    return false;
  }
  let proximo = 1;
  for (const nome of longo.slice(1, -1)) {
    if (nome === curto[proximo] && proximo < curto.length - 1) proximo++;
  }
  return proximo === curto.length - 1;
}

export function compararNomesIdentidade(nomeExtraido, nomeCadastrado) {
  const extraido = normalizarNomeIdentidade(nomeExtraido);
  const cadastrado = normalizarNomeIdentidade(nomeCadastrado);
  let status;
  if (!extraido) status = 'ausente';
  else if (!cadastrado) status = 'cadastro_ausente';
  else if (extraido === cadastrado) status = 'compativel';
  else if (omiteNomesIntermediarios(extraido.split(' '), cadastrado.split(' '))) status = 'abreviado';
  else status = 'divergente';
  return { status, compativel: status === 'compativel', divergente: status === 'divergente', extraido, cadastrado };
}
