# Coleta Própria de Dados e Geocodificador Offline ("Nosso Nominatim")

Branch: `pl21-coleta-propria` (não mesclada à `main`, nenhum cron ativado, nenhuma alteração no Cloudflare).
Créditos obrigatórios: **IBGE (CNEFE, Censo 2022)** e **© OpenStreetMap contributors (ODbL)**.

## 1. Auditoria dos Serviços Externos

| Serviço | Status | Evidência (logs GH Actions / código) | Limite gratuito | Rendimento atual |
|---|---|---|---|---|
| **Gemini Search Grounding** (`google_gemini`) | **Quebrado** | Run `53229985469` e `53228387070`: HTTP 429 ("You exceeded your current quota") em `gemini-3.8-flash` e `gemini-3.7-flash` | 0 req/dia grátis para grounding | 0% (0 notas) |
| **Gemini Texto** (`gemini-3.5-flash-lite`) | **Funcionando** | Run `53229985469`: 4/4 chamadas HTTP 200, 0 timeouts (após ajuste para 60 s), 0 HTTP 429 | ~15 RPM / ~1.000 RPD grátis | 100% leitura OK; 0 notas quando a página não contém avaliação |
| **Groq Compound** (`compound-beta`) | **Quebrado** | Modelos compound descontinuados pela Groq | N/A | 0% |
| **Groq `openai/gpt-oss-20b` + `browser_search`** | **Severamente limitado** | Run `53229985469`: 2 chamadas HTTP 200 (sem nota) e bloqueio imediato HTTP 429 na 3ª | TPM/RPM muito baixo para `browser_search` | Muito baixo (~2 notas em 15 no AC no run `53228387070`) |
| **Groq Texto** (`openai/gpt-oss-20b`) | **Funcionando (limitado)** | Run `53201810460` (Frente C, PB/RN): HTTP 200 em 8/11 (PB) e 6/11 (RN) | Limite diário/RPM grátis | ~55–73% OK na extração de cardápios |
| **Tavily Search** | **Inativo** | `TAVILY_API_KEY` ainda não configurada (`tavily_usadas_mes: 0`) | 1.000 buscas/mês (teto interno: 900/mês) | 0 (aguardando criação de conta) |
| **DuckDuckGo HTML** | **Quebrado / Bloqueado** | Run `53229985469`: `duckduckgo: indisponível` (0/1); timeout em teste direto da máquina | Sem API oficial; bloqueia IPs de datacenter | 0% |
| **Nominatim público (OSM)** | **Limitado** | Run `53204123390` (RR): 250 proc., 128 melhoradas, 0 erros; Run `53131652436` (AC): 250 proc., 142 melhoradas | 1 req/s; teto de política e do revisor ~1.000/dia | ~51–57% de melhoria sobre a fila 3–5, mas levaria anos para cobrir SP |
| **CNEFE 2022 (IBGE)** | **Funcionando (offline)** | Integrado ao ETL mensal; AC 69,5% -> 77,0% PJ em nível 1–2; SP amostra 96,7% | Ilimitado (download público IBGE) | Alto (base principal de endereços) |
| **Sites próprios (Frente B, via domínio do e-mail)** | **Funcionando** | Run `53201810460` (PB): 45/80 sites no ar (56%); SP: 54/80 (67,5%); 569 sites em 15 UFs | Gratuito (respeitando robots.txt e pausa por host) | 45–68% de sites ativos; principal fonte de WhatsApp/Instagram/cardápio |
| **Common Crawl (Plano B)** | **Funcionando (limitado)** | `cc_usadas_mes: 45` no run `53229985469` | Teto interno 1.500/mês, 12/job, >=2 s/req | Complementar (22/50 páginas legíveis na avaliação) |
| **Portal da Transparência (CEIS/CNEP)** | **Funcionando** | Run `53201810460` (PB): 5.000 CNPJs checados em ~4 s (`ceis+cnep`) | Download público gratuito | 100% leitura OK |
| **PGFN (Dívida Ativa)** | **Limitado** | Exige CSV local pré-baixado (`PGFN_DIR`), URL muda com frequência | Público gratuito | 0% automatizado hoje |
| **OSM Overpass API** | **Limitado** | 1 consulta bbox SP (18,9 MB) em 1,5 s; sujeito a rate limit em massa | Uso moderado; proibido bulk scraping | Substituível 100% pelos extratos Geofabrik offline |
| **Google Maps / Reclame Aqui / Instagram / consumidor.gov.br** | **Desligados / Bloqueados** | `politica_fontes.json` + checagem direta de `robots.txt`: Google Maps proibido pelos ToS; Instagram proíbe coleta no `robots.txt` e exige login; Reclame Aqui bloqueia `/busca/`; `dados.mj.gov.br` não resolveu | N/A | 0% |

## 2. Geocodificador Offline Próprio ("Nosso Nominatim")

Implementado em `src/geomarket/enriquecimento/osm_geo.py`:
- **Entrada**: extratos regionais da Geofabrik (`norte` 155 MB, `centro-oeste` 203 MB, `sul` 419 MB, `nordeste` 428 MB, `sudeste` 829 MB) processados em streaming via `pyosmium` (`locations=True`), filtrados pela bbox da UF.
- **Saída cacheável (pública/ODbL)**: `osm_enderecos_<UF>.parquet`, `osm_ruas_<UF>.parquet` e `osm_pois_<UF>.parquet` (no Acre: 1,6 MB ao todo, extraídos em 48,2 s).
- **Cascata**: CNEFE 2022 -> OSM `addr:housenumber` (nível 1) -> OSM interpolação/centroide de rua (nível 2) -> CEP (nível 3) -> bairro (nível 4, teto obrigatório de 2135) -> município (nível 5). Nominatim fica apenas como último fallback para PJ em nível 3–5.
- **Regras garantidas em código e testes**: MEI excluído; natureza 2135 travada em nível >= 4 (bairro); créditos IBGE + OSM/ODbL.

### Resultados Medidos
- **Acre (32.778 empresas: 23.257 PJ + 9.521 EI 2135)**:
  - Nível 1–2 (PJ): Base `69,5%` (16.157) -> CNEFE-only `77,0%` (17.916) -> **CNEFE+OSM `79,6%` (18.512)** em 5,44 s.
  - Melhorias do OSM sobre CNEFE-only: **+2.475 PJ melhoradas** (1.486 promovidas a rooftop nível 1, 58 interpolação nível 2, 244 centroide de rua nível 2, 687 CEP nível 3), **0 pioras**.
  - Fila Nominatim (PJ nível 3–5): caiu de 5.341 para **4.745 (-11,2%)**.
  - EI 2135: 100% em nível 4 (9.089) ou 5 (432).
  - Comparação com o cache real do Nominatim no AC (163 CNPJs): offline empata ou vence em **118/163 (72,4%)**, distância mediana **215 m** (contra 461 m do CNEFE-only).
- **Amostra de São Paulo capital (20.000 PJ — Pirituba / Zona Oeste / Lapa / Pinheiros)**:
  - Nível 1–2 (PJ): Base `94,5%` (18.896) -> CNEFE-only `96,7%` (19.340) -> **CNEFE+OSM `96,8%` (19.353)** em 49,6 s (+1,8 s sobre CNEFE-only).
  - Melhorias do OSM sobre CNEFE-only: **+619 PJ melhoradas** (**+598 promovidas a rooftop nível 1**), **0 pioras**.

## 3. Coletor Próprio ("Nosso Web Scraping")

Implementado em `src/geomarket/enriquecimento/coletor.py`:
- `FilaDominios`: fila em rodízio por domínio com pausa mínima de 2 s/domínio (respeitando `Crawl-delay` até 10 s) e cooldown imediato de 1 h ao sofrer bloqueio.
- `ClientePolido`: `User-Agent` identificável com contato, checagem prévia de `politica_fontes.json`, SSRF guard, `CacheRobots` (fail-closed em 5xx), timeout `(5, 12)` s, limite 2 MB, zero retry storm, parada imediata em captcha/WAF/login wall.
- Privacidade: pula 2135 e MEI, remove CPFs, descarta HTML bruto imediatamente após extrair campos estruturados.
- `cruzar_osm_pois`: cruzamento 100% offline dos POIs do OSM com CNPJs PJ por nome normalizado + proximidade (<= 350 m).

### Resultados Medidos no Acre
- **POIs OSM offline (AC, 23.257 PJ, 7,41 s, 0 requisições HTTP)**: **267 matches** (147 telefones, 15 horários, 5 sites, 4 cozinhas, 2 Instagram). Na amostra de 20k PJ de SP: **60 matches** (12 sites, 11 horários, 9 telefones, 2 Instagram).
- **Coletor educado em 25 domínios reais de PJ do AC (35,8 s)**: **13/25 OK (52,0%)**, 10 recusados por `robots.txt`/fail-closed, 2 parados em WAF/captcha sem retry, 0 erros; extraiu **10 Instagram (77%)**, **6 WhatsApp (46%)**, **2 links de cardápio (15%)**, **1 horário (8%)**, **13 sinais de atividade (100%)**, **0 notas JSON-LD**.

### Avaliação de Notas e "Em atividade"
- **Google Maps**: raspar viola os Termos de Serviço do Google e sofre bloqueio imediato — **não implementado** (mantido `proibido` em código e em `politica_fontes.json`).
- **Instagram**: `robots.txt` proíbe coleta automatizada sem autorização escrita e perfis exigem login — **não implementado** (`so_link`).
- **Alternativas viáveis e gratuitas para "Em atividade"**: (1) site próprio respondendo HTTP 200 + ano de copyright/Last-Modified; (2) presença/tags `opening_hours` ou `disused:*` em POIs do OSM; (3) CEIS/CNEP/PGFN; (4) JSON-LD `AggregateRating` nos sites das próprias empresas; (5) quando o usuário aprovar o 2FA do Google, Tavily (<=900/mês) para complementar notas.

## 4. Agendamento Contínuo Proposto (GitHub Actions Grátis)

- **Índice OSM por região (mensal, 1x/mês após o ETL CNEFE)**: 5 jobs sequenciais (1 por região Geofabrik), ~15–20 min no total, publica Parquets públicos/ODbL (`geomarket-ibge` ou release `osm-indices`). Zero escrita direta no D1 — entra no diff mensal respeitando <=10% da cota diária de escrita do D1, teto de 60%, depois das 21h BRT, com log em `admin_auditoria`.
- **Coleta contínua de sites próprios + POIs OSM (cron a cada 1h, >=15 min, 1 UF por vez com trava `concurrency: group: coleta-uf-<UF>`)**:
  - Checkpoint cifrado por UF na release privada `enriquecimento` (cursor de bloco + fila de domínios).
  - 24 execuções/dia × ~150 domínios/execução (~8 min/job com rodízio entre domínios a 2 s/domínio) = **~3.600 domínios/dia** (~1.800 sites vivos/dia).
  - **Escrita no D1**: somente por diff em lotes, no máximo **1.500–2.000 linhas/dia** (<4% da cota diária de 100k escritas do D1 grátis, bem abaixo do limite de 10% e do teto de 60%), janela noturna (>21h BRT) para lotes maiores, sempre gravando em `admin_auditoria`.
  - **Tempo até cobertura útil em SP**: ~15–20% das 4,8M empresas de SP têm domínio de e-mail próprio (~700k–900k domínios, priorizando restaurantes/varejo/score alto). Os **top 100.000 estabelecimentos prioritários de SP** levam **~28 dias** a 3.600 domínios/dia; o cruzamento offline de **OSM Geo + OSM POIs para SP inteiro** fica pronto em **1 única rodada mensal (~10 min)**.
