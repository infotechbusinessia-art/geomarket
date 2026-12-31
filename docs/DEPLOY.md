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

1. Só recursos `geomarket-*`. O `deploy.sh` recusa rota, domínio, cron, KV, R2 ou nome fora do prefixo, e isso
   é coberto por `scripts/test_deploy.mjs`.
2. O token vai só no comando. Ele nunca é gravado em arquivo nem vira segredo do Worker.
3. Nada pago e nenhum cron.

## Limites de uso

| Recurso | Teto do Geo Market | Ao chegar no teto |
| --- | --- | --- |
| IA (neurons) | 15% da cota diária da conta | O consultor responde direto da base, sem IA |
| Requisições do Worker | 20% | A API responde 429 até as 21h de Brasília |
| D1, linhas lidas e gravadas | 20% cada | A API responde 429 até as 21h de Brasília |

Páginas, mapa e contagens são arquivos estáticos: não gastam cota e continuam no ar com a API parada. KV e R2
não são usados.

O consumo é contado pelo próprio portal, na tabela `uso_dia`. A trava de 70% do uso de IA da conta inteira só
funciona com um token separado, de leitura (**Account Analytics: Read**), no segredo `CF_API_TOKEN`. Sem ele a
trava fica desligada e o painel mostra isso. Nunca use ali o token de deploy.

## Configuração

`apps/api/wrangler.toml` é a única configuração do Worker. O gerador copia esse arquivo e troca só os caminhos;
o `apply` preenche os identificadores.
