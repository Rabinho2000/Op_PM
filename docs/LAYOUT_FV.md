# Layout FV (Solcor PV Layout dentro do Op_PM)

A ferramenta Solcor PV Layout (implantação de painéis sobre a vista de satélite)
abre dentro do Op_PM, por obra. Era um único HTML que guardava tudo no browser;
aqui os layouts ficam na base de dados, em cada obra.

## Onde aparece

- Menu **Layout FV** (`/layout-fv`): obras com layout e pesquisa para abrir qualquer obra.
- Separador **Layout FV** na obra: layouts guardados e botão para abrir a ferramenta.
- Página da ferramenta: `/projects/{id}/layout-fv`.

Quem vê a obra vê o layout. Só quem pode editar a obra (`can_edit_project`) grava;
os outros abrem em modo só leitura.

## Como está montado

```
página (/projects/{id}/layout-fv, CSP normal)
 ├─ GET /api/pv-layout-tool           → HTML privado (PV_LAYOUT_TOOL_FILE, até 8 MiB)
 ├─ GET /api/projects/{id}/pv-layout   → preferências + layouts da obra
 └─ <iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox">
      /pv-layout-frame.html + /pv-layout-frame.js  (origem opaca, CSP própria, sem rede)
        ├─ recebe {html, storage, records} por postMessage
        ├─ localStorage e indexedDB em memória (o que a ferramenta usava)
        └─ devolve alterações e descargas por postMessage
 ├─ PUT /api/projects/{id}/pv-layout/storage            (chaves solcor-fv-*, até 8 MB)
 ├─ PUT /api/projects/{id}/pv-layout/records/{rid}      (um layout, até 20 MB; a imagem
 │                                                       de fundo só segue quando muda)
 └─ DELETE /api/projects/{id}/pv-layout/records/{rid}
```

- O iframe não tem `allow-same-origin`: não vê os tokens MSAL, os cookies nem o DOM da página.
- `frontend/docker/security-csp-pvlayout.conf`: `connect-src 'none'`; scripts inline e eval
  só nessa página (a ferramenta é um HTML com scripts embutidos); cdnjs para o jsPDF;
  fontes Google; `frame-ancestors 'self'`.
- O assistente com IA da ferramenta fica escondido (só funciona no claude.ai).

## Instalar no servidor

1. Copiar `solcor-pv-layout.html` para uma pasta privada fora do Git (ex.: junto do motor de cabos).
2. Montá-lo só de leitura no contentor do backend.
3. `PV_LAYOUT_TOOL_FILE=/caminho/no/contentor/solcor-pv-layout.html` no `.env` e reiniciar.

Atualizar a ferramenta é só substituir o ficheiro: o backend lê-o de novo quando muda.
