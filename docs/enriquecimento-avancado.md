# Enriquecimento avançado e geocodificação — avaliação e decisões

## 1. Geocodificação lenta via OSM Nominatim
- **Política pública respeitada estritamente:** `<= 1 req/s` (intervalo mínimo configurado de `1,1 s`), `User-Agent` identificável (`InfoTechBIGeoMarket/1.0`) com contato `infotech.business.ia@gmail.com`, zero paralelismo (`concurrency: geomarket-geocodificar`), zero uso em autocomplete e parada imediata em HTTP 429/503.
- **Cache permanente cifrado:** `nominatim-cache.parquet.aes` e `geo-atual.parquet.aes` na release `enriquecimento` do repositório privado `geomarket-dados` (nunca no repositório público). Endereços já consultados não são repetidos; resultados negativos ficam em cache por 180 dias.
- **Prioridade da fila:** (1) empresas compradas / mais buscadas / pedidas pelo admin; (2) empresas já enriquecidas pelas frentes A–D; (3) demais vendáveis com precisão `>= 3` (CEP/bairro/município) ou `0`, em rodízio de UFs.
- **Ritmo e vazão:** 4 execuções/dia (cron `17 3,9,15,21 * * *`) × 250 endereços/lote = **~1.000 endereços novos/dia** (~30.000/mês), ~5 min por execução.
- **Privacidade (natureza 2135):** empresários individuais (`pn = true`) são pulados na fila do Nominatim e limitados ao nível de bairro/setor censitário em todas as rotas e telas.

## 2. Tipos de enriquecimento avaliados

| Tipo | Situação | Motivo / Como funciona |
|---|---|---|
| **Concorrência e entorno (500 m e 1 km)** | **Implementado** | Calculado direto sobre os segmentos reais da própria base (14,6 M de empresas com CNAE + subtipo + coordenadas) via Haversine em `apps/web/src/lib/entorno.ts`. Custo zero, zero API externa. |
| **Renda, população e famílias do setor censitário (IBGE + POF)** | **Implementado** | Exibido no Perfil (`Entorno, concorrência e mercado`) a partir dos dados Censo 2022 + POF já empacotados por setor censitário. |
| **Sinais digitais passivos do site (WhatsApp, redes, delivery, stack, horário)** | **Implementado** | Extraídos sem gastar IA e sem requisições extras em `cardapio.py` (`extrair_sinais_digitais`) a partir do HTML da própria empresa. Plataformas de delivery (iFood, Rappi, Anota Aí, Goomer, Cardápio Web etc.) entram apenas como link, respeitando os termos. |
| **Classificação cadastral (faixa de capital social, filiais, idade, Simples Nacional)** | **Implementado** | Extraído da base oficial da Receita Federal e exibido nos filtros e no Perfil/Admin. |
| **Reputação pública (estrelas, nota numérica, nº de avaliações e fonte)** | **Implementado** | Extraído via Tavily (teto 900 buscas/mês) com detecção de fonte pela URL (Google Maps, Reclame Aqui, TripAdvisor, iFood etc.) e exibido no Perfil, Cartões e Admin. |
| **Regularidade / sanções e dívida ativa (Frente A)** | **Implementado** | Mantido na Frente A e refletido na pontuação explicada. |
| **OSM Overpass API (POIs próximos em lote)** | **Descartado para lote** | Instâncias públicas do Overpass têm limite severo de concorrência e timeouts em capitais brasileiras; além disso, nossa própria base Receita + IBGE tem cobertura comercial muito superior no Brasil (14,6 M empresas). Pode ser reavaliado no futuro apenas sob demanda para POIs não comerciais (hospitais, escolas, metrô). |
| **Scraping direto de Google Maps / Instagram / iFood / Reclame Aqui** | **Descartado** | Viola termos de uso e sofre bloqueio (JS/403) nos runners do Actions. Mantemos apenas descoberta de links no site da própria empresa + busca agregada Tavily. |
