# Conector MCP: o Op_PM dentro do Claude de cada pessoa

Cada pessoa usa o seu Claude (claude.ai ou a app Claude, de preferência o plano
Team/Enterprise da Solcor) e liga o conector "Op_PM". O Claude passa a poder
consultar as obras, tarefas, planeamento e pedidos de material **que essa pessoa
vê no Op_PM**, entrando com a conta Microsoft dela. Só leitura.

Decisão de 29/11/2026: avançar com o conector (além do assistente dentro do Op_PM,
que continua disponível com a chave da empresa).

## O que a pessoa pode fazer no Claude

- "Que obras tenho em construção?", "Que tarefas estão em atraso?",
  "O que está planeado para a próxima semana?", "Resume a obra X".
- Juntar com o resto do Claude: rascunhar o email ao cliente no Outlook (conector
  Microsoft 365), criar um documento ou uma folha de cálculo com os dados, etc.
- Alterar dados continua a ser no Op_PM.

## Como funciona

```
Claude (conta da pessoa)
   │  OAuth 2.1 (registo automático de cliente)
   ▼
Conector MCP do Op_PM  (serviço `mcp`, uvicorn app.mcp_server:app, porta 8001)
   │  proxy OAuth (FastMCP AzureProvider) ──► login Microsoft (Entra ID)
   │  em cada chamada: o Op_PM revalida o token Microsoft com as regras da API
   │  (tenant, audiência, scope delegado, oid) e liga-o ao utilizador provisionado
   ▼
mesma base de dados e mesmas consultas de âmbito do Op_PM
```

- Ferramentas (todas só de leitura): `quem_sou_eu`, `procurar_obras`, `ver_obra`,
  `listar_tarefas`, `ver_planeamento`, `listar_pedidos_material`. São as do
  assistente (`app/services/assistant.py`), com o mesmo âmbito.
- Permissão exigida: `ai.use_tools` (Administrador, Chefe de Operações, PMs).
- Cada chamada fica no `ai_audit_log` como `mcp.<ferramenta>`.
- Limite: `MCP_REQUESTS_PER_HOUR` consultas por pessoa e por hora (300).
- Os dados consultados vão para o Claude da pessoa, nas condições do plano dela.
  Com Team/Enterprise valem as condições comerciais (sem treino de modelos por
  omissão). Por isso convém usar contas da empresa, não contas pessoais.

## O que é preciso decidir/fazer no servidor (Sérgio)

### 1. Endereço público só para o conector

O Claude liga a partir dos servidores da Anthropic, por isso o conector precisa de
um endereço HTTPS público (ex.: `https://mcp-oppm.solcor.pt`). A API e a página do
Op_PM continuam só na rede privada: o proxy público deve encaminhar **só** estes
caminhos para o serviço `mcp` (porta 8001):

```
/mcp
/authorize   /token   /register   /consent   /auth/callback
/.well-known/oauth-authorization-server
/.well-known/oauth-protected-resource/mcp
```

Tudo o resto: 404. Certificado válido (Let's Encrypt, por exemplo).

### 2. Entra ID (na app do Op_PM, a mesma do login)

1. **Authentication → Add a platform → Web**: redirect URI
   `https://<endereço público>/auth/callback`.
2. **Certificates & secrets → New client secret**: guardar o valor num ficheiro
   privado (uma linha) e apontar `MCP_ENTRA_CLIENT_SECRET_FILE` para ele.
3. **Expose an API**: confirmar o Application ID URI (normalmente
   `api://<client id>`; se for outro, pôr em `MCP_ENTRA_IDENTIFIER_URI`) e o scope
   do Op_PM (o de `ENTRA_REQUIRED_SCOPE`, ex.: `access_as_user`).
4. **Manifest**: `"requestedAccessTokenVersion": 2`.

### 3. Chave de assinatura

Gerar uma chave aleatória longa num ficheiro privado e apontar
`MCP_JWT_SIGNING_KEY_FILE` para ele:

```bash
openssl rand -base64 48 > /caminho/privado/mcp-jwt-key && chmod 600 /caminho/privado/mcp-jwt-key
```

Trocar esta chave obriga todas as pessoas a voltar a ligar o conector.

### 4. `.env` e arranque

```
MCP_ENABLED=true
MCP_PUBLIC_URL=https://mcp-oppm.solcor.pt
MCP_ENTRA_CLIENT_ID=            # vazio: usa ENTRA_CLIENT_ID
MCP_ENTRA_CLIENT_SECRET_FILE=/run/secrets/mcp_entra_client_secret
MCP_ENTRA_IDENTIFIER_URI=       # vazio: api://<client id>
MCP_JWT_SIGNING_KEY_FILE=/run/secrets/mcp_jwt_signing_key
MCP_OAUTH_STORE_DIR=/app/data/mcp-oauth
MCP_REQUESTS_PER_HOUR=300
```

Serviço `mcp` no `docker-compose.production.example.yml` (perfil `mcp`, um
worker, porta só em 127.0.0.1:8001 para o proxy). Se faltar configuração, o
serviço não arranca e diz o que falta.

## Ligar no Claude (cada pessoa, ou o administrador para a equipa)

- **Team/Enterprise:** o administrador adiciona o conector em Organization settings
  → Connectors → Add custom connector, com o URL `https://<endereço público>/mcp`.
  Cada pessoa depois carrega em "Connect" e entra com a conta Microsoft.
- **Conta individual:** Settings → Connectors → Add custom connector → mesmo URL.
- Autenticação: OAuth; cliente: "Register automatically".
- Da primeira vez aparece uma página de consentimento do conector e depois o login
  Microsoft.

## Testar localmente (sem Entra)

Em local (`AUTH_ENABLED=false`) o conector aceita o cabeçalho de desenvolvimento:

```bash
cd backend && MCP_ENABLED=true .venv/bin/uvicorn app.mcp_server:app --port 8101
```

e um cliente MCP com `X-Dev-User-Email: chefe.sintetico@example.invalid`. O login
Microsoft real só se pode testar com o Entra configurado e o endereço público.
