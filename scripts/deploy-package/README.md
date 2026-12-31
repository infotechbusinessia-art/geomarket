# Geo Market: pacote de deploy de teste

Publica o portal em `https://geomarket-api.<subdomínio>.workers.dev`, no plano gratuito, com Pix simulado.

Precisa de Linux x64, Node 20 ou mais novo e um token com **Workers Scripts, D1 e Workers AI: Edit** e
**Account Settings: Read**. O token vai só no comando; o pacote não o grava nem mostra.

```bash
CLOUDFLARE_API_TOKEN='…' ./deploy.sh plan     # mostra o que mudaria, sem alterar nada
CLOUDFLARE_API_TOKEN='…' ./deploy.sh apply    # publica
./deploy.sh smoke https://geomarket-api.<subdomínio>.workers.dev
```

## O que o `apply` faz

1. Cria ou reaproveita o D1 `geomarket-db`.
2. Aplica o schema, que só cria o que falta.
3. Aplica a carga de São Paulo se ela for diferente da que já está no banco. Contas, saldos, compras e
   pedidos de remoção são mantidos.
4. Grava os segredos `MOCK_WEBHOOK_SECRET` e `ADMIN_BOOTSTRAP_CODE` no Worker.
5. Publica o Worker `geomarket-api` com o site.
6. Mostra **uma vez** o código do `/admin`.

Rodar de novo é seguro. Cada `apply` gera um código novo e encerra as sessões abertas do admin.

## Entrar no `/admin`

Use `infotech.business.ia@gmail.com` e o código mostrado. Ele vale um login e a sessão dura 7 dias. Para
gerar outro sem publicar de novo, na mesma pasta em que rodou o `apply`:

```bash
CLOUDFLARE_API_TOKEN='…' ./deploy.sh novo-codigo
```

## O que não é tocado

Workers e bancos sem o prefixo `geomarket-`, Pages, DNS, zonas, Access, cobrança, KV e R2. O `deploy.sh` para
antes de publicar se a configuração tiver rota, domínio, cron ou recurso fora do prefixo.

O KV `geomarket-kv` e as tabelas antigas `lead_vitrine`, `cota_uso_dia`, `metrica_evento`, `fonte_saude` e
`admin_login_codigo`, criados por versões anteriores, não são mais usados e ficam como estão.

## Limites

| Trava | Valor |
| --- | --- |
| IA do Geo Market | 15% da cota diária de neurons da conta; depois disso o consultor responde sem IA |
| Requisições e D1 (leitura e gravação) | 20% da cota diária cada; depois disso a API responde 429 até as 21h |
| IA na conta inteira | trava de 70%, **desligada** sem um token com Account Analytics: Read |
| Pedidos por visitante | 60 por minuto, e menos em login, remoção, comparação de base e IA |

O portal mede o próprio consumo. Ele não enxerga o que outros projetos da conta gastam.

## O que o `smoke` deixa no site

Cada execução cria um visitante de teste, um Pix simulado aprovado e uma compra de 1 crédito, que entram nos
números do painel.

## Testar sem conta na Cloudflare

```bash
./deploy.sh local                          # sobe em http://127.0.0.1:8788
./deploy.sh smoke http://127.0.0.1:8788    # em outro terminal
```

Localmente a IA fica desligada e o consultor responde direto da base.
