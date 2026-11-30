# Página de download do Hitchhike

O site é estático. `dist/index.html` e `dist/styles.css` contêm a página, `dist/app.js` configura o botão de download e `dist/config.js` indica o APK público de demonstração. O [site publicado](https://hitchhike-9568f.web.app/#download) identifica os pagamentos como fictícios.

Para conferir localmente, abra `dist/index.html` no navegador. Para atualizar a distribuição, envie o APK assinado a uma versão pública no GitHub e atualize o endereço HTTPS, a versão, o tamanho e a data em `dist/config.js`. Atualize também o parâmetro `v` na referência a `config.js` em `dist/index.html`.

Para publicar apenas a página, execute a partir deste diretório.

```sh
firebase deploy --only hosting --project hitchhike-9568f
```
