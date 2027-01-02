# Info Tech BI Geo Market

Portal de leads de CNPJ e inteligência de mercado para o Brasil. Pesquisa grátis no mapa; compra por créditos (Pix simulado na versão de teste).

## Rodar

Node 20+, pnpm 9. O build usa o pacote em `~/geomarket-dados/pacotes/AAAA-MM` (ou `GEOMARKET_PACOTE`). Sem ele, cai em `fixtures/pacote`.

```bash
pnpm install
pnpm build:web
pnpm preparar      # banco local + código do admin (um login, no terminal)
cd apps/api && npx wrangler dev --local --ip 127.0.0.1 --port 8791 \
  --var PUBLIC_RATE_LIMIT_PER_MIN:2000
```

A chave AES dos contatos vem de `~/geomarket-dados/chave-dos-dados.txt` (nunca no git).

## Testar

```bash
pnpm test
pnpm typecheck
SITE=http://127.0.0.1:8791 FOTOS=/tmp/fotos pnpm e2e
```

O e2e gasta o código do admin: rode `pnpm preparar` (e reinicie o Worker) antes de repetir.

## Organização

| Caminho | O que é |
| --- | --- |
| `apps/web` | Site React + Leaflet; build gera HTML por rota e por cidade |
| `apps/api` | Worker Hono: compra, créditos, listas, consultor, admin, robôs |
| `packages/core` | Preços, CNPJ, cotas, planilhas, formato do pacote |
| `packages/mercado` | Consumo POF e share |
| `packages/reputacao` | Extratores e guards de reputação (frente D) |
| `src/geomarket` | Pipeline Receita/IBGE/POF e enriquecimento |

## Dados e docs

- Pipeline: `PYTHONPATH=src python3 -m geomarket tudo --mes 2026-11`
- Progresso: `docs/PROGRESSO_PRODUCAO.md` · relatório final: `docs/RELATORIO_FINAL_PRODUCAO.md`
- Fases: `FASE-1-DADOS.md`, `FASE-2-MAPA-PORTAL.md`, `FASE-3-ENRIQUECIMENTO.md`, `FASE-4-ADMIN-PRODUCAO.md`, `PRODUCAO.md`
- Deploy: `python3 scripts/build_deploy_package.py` → `CLOUDFLARE_API_TOKEN=… GEOMARKET_DATA_KEY=… ./deploy.sh plan|apply`

## Regras

- MEI só em contagem; EI sem contato; sem sócio PF; opt-out sai da venda.
- Só recursos `geomarket-*` em `*.workers.dev`; cotas próprias ≤ 20% (IA ≤ 15%).

## Fontes geográficas

- Localização das empresas: Fonte: IBGE, CNEFE, Censo 2022 (`src/geomarket/geo.py`).
- Grafia aproximada de rua no CNEFE: não vale para nomes com número; casos duvidosos não sobem de nível e seguem para CEP, bairro ou município (docs/avaliacao-cnefe.md).
- Mapa de fundo e geocodificação complementar: © OpenStreetMap contributors (ODbL), via Nominatim.
- OpenStreetMap (ODbL), campos derivados: o geocodificador offline (`osm_geo.py`) usa endereços (`addr:housenumber`), ruas e CEP do OSM para melhorar coordenadas de PJ; a coordenada gravada pode vir do OSM (fonte `osm_endereco`). O cruzamento de POIs do OSM (telefone, horário, site, Instagram do POI) fica só interno, com a flag de fonte `osm_poi`, e não entra no pacote público nem no vendido até haver decisão. A atribuição "© OpenStreetMap contributors (ODbL)" aparece nos créditos do mapa e no rodapé do site.
- Coletor piloto de sites próprios (`coletor_piloto.py`): só PJ não MEI e não 2135 com domínio próprio no e-mail; respeita robots.txt, >= 2 s por domínio, até 3 páginas do mesmo domínio, revisita só após 30 dias. Guarda site, cardápio, telefone e e-mail corporativos, só no estado cifrado da release privada.
- Pontuação do lead, critério "Endereço no mapa": nível 1 = 15, nível 2 "Na rua (aproximado)" = 12, nível 3 (CEP) = 8, nível 4 (bairro) = 4. O ganho de +4 pontos sobre o CEP vale só para "Na rua (aproximado)".
- Importação de mudanças de geolocalização no D1, se um dia for feita: só o diff, em lotes, depois das 21h BRT, até 10.000 linhas por execução e dentro do teto de 60% da conta, com a contagem em `admin_auditoria` como primeira instrução de cada lote, somente com validação manual registrada de erro claro até 2% (`src/geomarket/importar_geo_diff.py`, só gera o plano).

## Nomes de empresas e LGPD

- O nome sem máscara só aparece para o admin logado e, para o cliente, apenas nas empresas que a própria conta comprou (conferido no servidor, empresa por empresa, a cada consulta). Empresário individual (2135) nunca mostra nome.
- Risco LGPD: a razão social de empresas que não são 2135 também pode conter nome de pessoa, como em EIRELI e em sociedade limitada unipessoal (SLU). Por isso o nome completo fica restrito ao admin e às empresas compradas pelo cliente; visitantes veem só o nome parcial.
- O cookie do admin (gm_admin) vale só para /api, é httpOnly, Secure e SameSite=Strict, e a sessão dura no máximo 12 horas. As compras e a carteira do admin passam pelos apelidos /api/v1/compras, /api/v1/compras/orcamento e /api/v1/carteira.
- Consultas de nomes pelo admin (nomes.ver) são somadas numa linha de auditoria por admin a cada 10 minutos.
