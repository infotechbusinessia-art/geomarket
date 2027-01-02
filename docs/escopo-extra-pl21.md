# Escopo extra: Common Crawl, roteador de LLM e índice Geo Market

Protótipos. Nenhum cron novo, nenhum workflow novo, nada ligado em produção. Ligar depende de aprovação do revisor.

## 1. Descoberta de sites via Common Crawl (WET)

Módulo: `src/geomarket/enriquecimento/cc_cnpj.py`. Lê um WET em streaming, procura CNPJ formatado com dígito verificador válido em páginas .br e guarda só CNPJ, domínio, URL e data. Não guarda WARC nem texto bruto.

Medição em 4 arquivos WET do crawl CC-MAIN-2026-51 (posições 1, 25000, 50000 e 75000 da lista de 100.000), baixados com intervalo de 2 s e sem retry:

| arquivo | páginas | páginas .br | CNPJs únicos |
|---|---|---|---|
| wet0 | 22.399 | 398 | 84 |
| wet25000 | 23.468 | 377 | 76 |
| wet50000 | 23.810 | 378 | 60 |
| wet75000 | 22.963 | 377 | 67 |

- 4 arquivos: 284 CNPJs únicos, 269 domínios. Sobreposição entre arquivos quase nula (287 pares).
- Contra a base vendável: 270 existem, 260 são PJ não 2135, 10 são 2135, 14 estão fora (MEI, baixada ou inexistente).
- Confirmados (PJ, domínio não governamental/educacional, e nome da empresa aparece no domínio ou o domínio é igual ao do e-mail próprio): 165 CNPJs, 164 domínios, cerca de 41 por arquivo.
- Média: 71 CNPJs únicos por arquivo WET; cerca de 3,4 s de leitura por arquivo.

Estimativa para o crawl inteiro (100.000 WET): teto linear de cerca de 7,2 milhões de CNPJs e cerca de 4,1 milhões confirmados. É teto, porque a sobreposição entre arquivos cresce conforme mais arquivos são lidos, e o número de CNPJs elegíveis no Brasil é 3,46 milhões (802 mil domínios únicos). A cobertura real só sai processando uma fração maior do crawl e medindo a curva de CNPJs únicos.

## 2. Roteador de LLM gratuito

Módulo: `src/geomarket/enriquecimento/roteador_llm.py`. Ordem: Gemini (texto) -> Groq -> Cloudflare Workers AI -> OpenRouter.

- A IA só extrai campos estruturados (segmento, serviços, horário, atende_online) de texto limpo. CPF é removido antes do envio e campos fora da lista são descartados.
- Workers AI respondeu pela API com GEOMARKET_CLOUDFLARE_API_TOKEN, sem mudar permissões: 3 de 3 textos, 0,47 a 0,56 s cada, JSON correto. Fica desligado por padrão (só liga com WORKERS_AI_LIGADO=1).
- Gemini e Groq: as chaves existem só como secrets do GitHub, não neste ambiente, então não foram medidas aqui. O fallback foi testado com resposta simulada (Gemini 429 -> Groq ok).
- OpenRouter: preparado, sem chave.

## 3. Índice Geo Market (0 a 100)

Módulo: `src/geomarket/enriquecimento/indice_reputacao.py`. Rótulo: "índice Geo Market". Não é nota do Google. Nunca calculado para 2135.

| componente | pontos |
|---|---|
| base | 30 |
| idade da empresa | +0 a 15 (1,5 por ano, teto 10 anos) |
| site próprio no ar | +15 |
| site atualizado (copyright ou Last-Modified no ano atual ou anterior) | +10 |
| horário publicado no site | +5 |
| link para rede social no próprio site (só a existência do link) | +5 |
| AggregateRating do JSON-LD do próprio site, com pelo menos 3 avaliações | +0 a 15 (nota/5 x 15) |
| OSM opening_hours | +5 |
| OSM fechado/desativado | -30 |
| CEIS ou CNEP | -40 |

Medição:
- AC, 23.257 PJ, só com idade: média 39,7, mediana 41, faixa 30 a 45. Os 9.521 registros 2135 ficaram sem índice.
- 16 sites do piloto AC: média 64,6, faixa 59 a 75. Copyright em 3, Last-Modified em 6, horário em 3, AggregateRating em 0.
- OSM POIs: AC 1.471 POIs, 76 com opening_hours, 0 fechados. SP 151.507 POIs, 16.720 com opening_hours, 214 fechados.
- CEIS/CNEP: o download do Portal da Transparência respondeu 403 neste ambiente, então a sanção ficou "não verificada" na medição.
