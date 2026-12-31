# Deploy

O portal roda em um único Worker (`geomarket-api`) com um banco D1 (`geomarket-db`), no plano gratuito e só em
`*.workers.dev`. A conta da Cloudflare é compartilhada com outros projetos, então tudo usa o prefixo
`geomarket-`.

## Gerar o pacote

```bash
pnpm pack:deploy
```

Sai em `/opt/cursor/artifacts/geomarket-deploy.tar.gz`. Leva o Worker empacotado, o site, o schema, a carga e o
wrangler, e roda em outra máquina sem este repositório. **O arquivo contém CNPJ, telefone e e-mail das empresas
da amostra: trate como reservado.**

## Publicar

```bash
tar -xzf geomarket-deploy.tar.gz && cd geomarket-deploy
CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan
CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply
./deploy.sh smoke https://geomarket-api.<subdomínio>.workers.dev
```

O que cada comando faz, as permissões do token e o acesso ao `/admin` estão no
[README do pacote](../scripts/deploy-package/README.md).

## Regras da conta compartilhada

1. Só recursos `geomarket-*`. O `deploy.sh` recusa rota, domínio, cron, R2, outro KV ou nome fora do prefixo, e isso
   é coberto por `scripts/test_deploy.mjs`.
2. O token vai só no comando. Ele nunca é gravado em arquivo nem vira segredo do Worker.
3. Nada pago e nenhum cron.

## Banco de dados

O schema tem versão (`apps/api/sql/schema.versao`). Para mudar: acrescente em `apps/api/schema.sql`, crie
`apps/api/sql/migracoes/NNNN_nome.sql` só com `CREATE … IF NOT EXISTS` e aumente a versão. O `apply` aplica o que
falta e nunca apaga; `reset.sql` só roda no ambiente local.

## Limites de uso

| Recurso | Teto do Geo Market | Ao chegar no teto |
| --- | --- | --- |
| IA (neurons) | KV `config:cotas` → `workers_ai_pct` (default **60%**, máx. **80%**) | Consultor responde só com a base |
| Requisições Worker / D1 | `servicos_pct` (default **60%**, máx. **80%**) | API 429 até 21h de Brasília |
| Corte da conta compartilhada | `corte_conta_pct` (default **95%**) via Account Analytics | 503 em IA e escritas não essenciais até o dia seguinte (UTC) |

Páginas, mapa e contagens são arquivos estáticos: não gastam cota e continuam no ar com a API parada.

O consumo próprio fica em `uso_dia`. Tetos mudam sem redeploy: `PUT /api/admin/cotas` grava no KV `geomarket-kv`.
Corte da conta exige `CF_ANALYTICS_TOKEN` (só **Account Analytics: Read**) + `CLOUDFLARE_ACCOUNT_ID`. Sem token ou
com falha na consulta: fail-safe no teto próprio **60%** e alerta no painel «corte da conta indisponível». Nunca
use o token de deploy.

## Configuração

`apps/api/wrangler.toml` é a única configuração do Worker. O gerador copia esse arquivo e troca só os caminhos;
o `apply` preenche os identificadores.
