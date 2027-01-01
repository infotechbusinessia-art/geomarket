# Avaliação do CNEFE do IBGE para geocodificar em massa (teste no Acre)

Data: 01/01/2027. Branch local `avaliar-cnefe`, sem deploy e sem push.
Protótipo: `src/geomarket/enriquecimento/cnefe.py`; testes: `tests/test_cnefe.py` (6 testes, dados sintéticos, sem rede).

## Conclusão principal

A base vendável **já é geocodificada pelo CNEFE**. O pipeline (`src/geomarket/geo.py`, função `localizar`) cruza o
endereço da Receita com o CNEFE 2022 desde a montagem da base `dados-2026-11`. Por isso o ganho de rodar o CNEFE de
novo é pequeno e vem só de regras mais soltas e de uma diferença de rótulo (centro da rua).

## Fonte, licença e campos

- URL: `https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV/UF/12_AC.zip`
  (mesmo caminho já usado em `src/geomarket/fontes.py`). Dicionário: `.../CSV/Dicionario_CNEFE_Censo_2022.xls`.
- Tamanho AC: zip 7,0 MB; CSV 65,3 MB; 410.524 registros (373.843 endereços únicos; um registro por espécie).
- Licença: o diretório do IBGE diz "Todos os arquivos aqui disponíveis são públicos". Não há arquivo de licença
  próprio; o Plano de Dados Abertos do IBGE trata os dados como abertos, com livre uso e, no máximo, exigência de
  citar a fonte. Usar com crédito "Fonte: IBGE, CNEFE, Censo Demográfico 2022".
- Campos usados: `COD_MUNICIPIO`, `COD_SETOR`, `CEP`, `DSC_LOCALIDADE` (bairro/localidade), `NOM_TIPO_SEGLOGR`,
  `NOM_TITULO_SEGLOGR`, `NOM_SEGLOGR`, `NUM_ENDERECO` (e `LOTE`/`CASA` no complemento), `LATITUDE`, `LONGITUDE`,
  `NV_GEO_COORD` (1 original, 2 modificada, 3 estimada, 4 face de quadra, 5 localidade, 6 setor). Só `NV_GEO_COORD <= 4`.
- No AC: NV 1 = 390.966; 2 = 18.528; 3 = 869; 4 = 85; 5 = 41; 6 = 35. Todos têm coordenada. 131.074 registros sem número.
- Existe também `Coordenadas_enderecos/` (AC 2,6 MB), mas sem logradouro/número/CEP, então não serve para casar endereço.

## Método do protótipo

Normalização reaproveitada de `geo.py` (acentos, abreviações, tipo e título do logradouro, número).
Cascata: exato CEP+rua+número (1) > exato município+rua+número com endereço compacto (1) > número vizinho até 200
no mesmo CEP (2) > número vizinho na mesma rua do município se compacta, ou no mesmo bairro (2) > grafia aproximada
(Jaro-Winkler >= 0,95, candidato único) dentro do CEP (1 ou 2) > centro da rua no CEP ou no município (2) > centro do
CEP pequeno (3) > centro do bairro (4) > município (5). Cada resultado guarda método e score.
Resultado final = melhor nível entre o atual e o CNEFE (nunca piora).

Natureza 2135: o pacote privado já vem sem logradouro, número e CEP; o protótipo também descarta esses campos e
limita o nível a 4.

## Acre: resultado

32.778 empresas vendáveis: 23.257 PJ e 9.521 de natureza 2135.

PJ, antes (nível atual) e depois (melhor entre atual e CNEFE):

| nível | antes | depois, sem grafia aproximada | depois, com grafia aproximada |
|---|---|---|---|
| 1 endereço exato | 10.575 | 10.584 | 10.772 |
| 2 rua | 5.582 | 7.145 | 7.332 |
| 3 CEP | 2.221 | 820 | 773 |
| 4 bairro | 2.918 | 2.759 | 2.466 |
| 5 município | 1.961 | 1.949 | 1.914 |
| níveis 1 ou 2 | 16.157 (69,5%) | 17.729 (76,2%) | 18.104 (77,8%) |

Das 7.100 PJ hoje nos níveis 3 a 5:

- 1.947 passam para 1 ou 2 com grafia aproximada (1.572 sem ela).
- Dessas, 1.132 já tinham o mesmo ponto (menos de 20 m): eram centro da rua gravado como nível 3 e agora são
  rotuladas como nível 2, igual ao "rua" do Nominatim. É mudança de rótulo, não de local.
- Ganho real de local: cerca de 815 PJ. 316 estavam no nível 3 e mudam de ponto (número vizinho na mesma rua em
  outro CEP, ou grafia aproximada); 499 estavam nos níveis 4 ou 5, sem coordenada gravada, e ganham ponto de rua ou endereço.
- Sobram cerca de 5.150 PJ nos níveis 3 a 5. Boa parte é "SN" (2.711 das 7.100) ou endereço rural
  (ramal, rodovia, estrada, seringal, colônia), que o CNEFE não resolve melhor.

Natureza 2135: nenhuma melhora possível pelo CNEFE além do que já existe, e a saída fica limitada a bairro (nível 4 ou 5).

## Precisão contra o Nominatim

Referência: `geo-atual` (release privada `enriquecimento`), 163 empresas do AC geocodificadas pelo Nominatim
(37 rooftop, 126 rua). 155 têm ponto do CNEFE no protótipo.

| grupo | n | mediana | p90 |
|---|---|---|---|
| todos com os dois pontos | 155 | 461 m | 4.087 m |
| CNEFE nível 2 (rua) | 94 | 288 m | 1.758 m |
| CNEFE nível 3 (CEP) | 8 | 198 m | 4.659 m |
| CNEFE nível 4 (bairro) | 53 | 1.169 m | 5.148 m |

Por método, nível 2: número vizinho na rua 166 m (mediana, n=24); centro da rua no CEP 450 m (n=53); centro da rua no
município 344 m (n=13).

O Nominatim não é verdade absoluta aqui: em só 80 dos 155 casos o ponto do Nominatim cai na mesma rua da empresa
(rua do ponto CNEFE mais próximo), contra 87 do CNEFE. 67 das 163 empresas do Nominatim são "SN".

Conferência manual de 10 casos (amostra fixa; endereços ficaram só no ambiente local):

- 4 casos em que os dois caem na mesma rua da empresa: 12 m, 12 m, 158 m e 461 m.
- 3 casos de CNEFE nível 4 (bairro): 1.456 m, 4.087 m e 5.318 m; em 2 deles o Nominatim também caiu em outra rua.
- 2 casos de CNEFE nível 3 (CEP): 23 m e 198 m, os dois com os dois pontos em outra rua.
- 1 caso de nível 3 com ponto de CEP.
- Leitura: quando o CNEFE acha a rua, fica perto; quando só acha o bairro, o erro passa de 1 km.

## Tempo e memória

- AC: preparar o CNEFE 0,7 s; casar 32.778 empresas 1,2 s (5,1 s com grafia aproximada); pico de memória 650 MB.
- SP (medido, não estimado): zip 1,08 GB, CSV 3,83 GB, parquet enxuto 419 MB, 13,09 milhões de endereços agrupados.
  Preparar 47 s; casar 4,85 milhões de empresas 85 s sem grafia aproximada e 127 s com ela; pico de memória 11,6 GB
  (inclui a leitura do pacote privado inteiro em pandas). Cabe no runner público (16 GB de RAM, ~14 GB de disco):
  pico de disco ~5,6 GB (zip + CSV + parquet + privado-SP). Com limite de memória do DuckDB em 3 GB falhou; com 6 GB funcionou.
- Achado: no DuckDB 2.0.1, `median` junto com `quantile_cont` no mesmo GROUP BY estoura disco/memória em SP
  (mais de 60 GB de spill). O protótipo calcula a dispersão numa agregação separada e junta depois.
- SP, PJ nos níveis 3 a 5 hoje: 440.575. Passam para 1 ou 2: 103.222 sem grafia aproximada, 166.621 com ela
  (boa parte é centro da rua reclassificado de 3 para 2, como no AC).

## Recomendação

1. Não vale um robô novo só para o CNEFE: a base já sai dele. Vale incorporar ao pipeline mensal (`geo.localizar`)
   as regras extras do protótipo: número vizinho na mesma rua e mesmo bairro, e grafia aproximada dentro do CEP.
2. Decidir o rótulo do centro da rua: hoje nível 3, no Nominatim nível 2. Se passar para 2, a precisão mostrada
   fica coerente entre as fontes, mas é só rótulo.
3. Job mensal por UF, depois do ETL: baixa o CNEFE da UF, gera o parquet, casa e grava só o resultado no fluxo
   privado cifrado. Custo estimado: menos de 5 minutos por UF, cerca de 1 hora para as 27 UFs, dentro da franquia grátis.
4. Nominatim fica só para o que continuar nos níveis 3 a 5, mantendo o limite de ~1.000 por dia e a prioridade atual.
5. Natureza 2135 continua limitada a bairro; nada de CNPJ + coordenada fora do fluxo privado cifrado.

## Integração no pipeline mensal (branch geo-cnefe-integrado)

As regras extras entraram em src/geomarket/geo.py, localizar:
- número vizinho (até 200) na mesma rua: mesmo CEP; município com rua compacta; mesmo bairro com rua compacta;
- grafia aproximada da rua (Jaro-Winkler >= 0,95, candidato único) dentro do CEP;
- centro da rua no CEP ou no município, agora gravado como nível 2 (antes 3), igual ao "rua" do Nominatim;
- dispersão (abertura) calculada em agregação separada da mediana, para não estourar memória em SP;
- pessoa natural (tipo pn, natureza 2135 fora do MEI) nunca fica melhor que bairro (nível >= 4); o setor continua
  gravado quando o casamento foi de rua ou CEP, como antes. MEI não é limitado e segue fora da base vendável.

Fila do Nominatim (geocodificar.py): só entram empresas nos níveis 3 a 5 (ou sem nível). Antes o nível 2 também entrava,
com prioridade menor. mesclar_geo: melhor nível vence; em empate fica o ponto que já estava gravado.

Validação no AC pelo caminho real (Receita 2026-11 -> classificados -> localizar), antes = código da main:

| grupo | nível | antes | depois |
|---|---|---|---|
| PJ | 1 | 10.580 | 10.758 |
| PJ | 2 | 5.581 | 7.401 |
| PJ | 3 | 2.222 | 731 |
| PJ | 4 | 2.921 | 2.457 |
| PJ | 5 | 1.963 | 1.920 |
| pessoa natural (2135 e outras) | 1 | 4.950 | 0 |
| pessoa natural | 2 | 2.239 | 0 |
| pessoa natural | 3 | 738 | 0 |
| pessoa natural | 4 | 1.168 | 9.125 |
| pessoa natural | 5 | 432 | 402 |

PJ: 22 empresas que estavam no nível 1 passaram para um nível pior (a grafia aproximada ou a ordem de casamento mudou o ponto).
localizar no AC: 1,8 s antes, 9,6 s depois; pico de memória 676 MB.
SP: preparar o CNEFE 30 s, localizar 221 s, pico 8,2 GB com memory_limit 8GB.

## Condições do revisor técnico (antes do merge)

1. **D1 só com o diff.** A carga mensal não grava no D1: a localização vai nos arquivos do pacote privado, e o D1 só
   recebe o robô Nominatim (`geo_enriquecimento`). Para o caso de levar mudanças de nível/coordenada ao D1, existe
   `src/geomarket/importar_geo_diff.py`, que só gera o plano (SQL) e nunca executa nada. Ele pega só as linhas cujo
   nível ou coordenada mudou, divide em lotes de 200 e recusa: antes das 21h BRT; mais de 10.000 linhas por execução
   (10% das 100.000 gravações diárias); passar de 60% da cota diária somando `--escritas-hoje`; SP inteiro numa
   execução (cada execução leva no máximo metade do diff de SP); natureza 2135 com nível 1 a 3. Cada lote registra a
   contagem em `admin_auditoria`. Uso: `python -m geomarket.importar_geo_diff --antes antigo.parquet --depois novo.parquet --uf SP --saida plano/`.
   Os arquivos saem numa pasta temporária e só trocam de nome no fim.
2. **Natureza 2135.** `geo.conferir_pessoa_natural` roda ao fim de cada `localizar`: se algum registro de pessoa
   natural (tipo `pn`, que inclui a natureza 2135 fora do MEI) sair com nível 1 a 3, o arquivo é apagado e a carga
   falha. Teste: `tests/geomarket/test_geo_condicoes.py`.
3. **Grafia aproximada.** Só dentro do mesmo CEP, só a rua mais parecida, e sem match se duas ruas empatam na melhor
   semelhança. Nunca vira nível 1, mesmo com o número igual (fica nível 2).
   Conferência manual de 50 casos do AC (32 de grafia aproximada e 18 de número vizinho pelo bairro, amostra fixa):
   4 erros claros (8%), todos de grafia aproximada em rodovia, ramal ou estrada com número no nome (ex.: AC 40 com
   AC 400, RAMAL 15 com RAMAL 16, km 20 com km 40, DERACRE com DERACRE 1); 3 casos duvidosos (6%), em que a rua com o
   mesmo nome existe no CEP mas o número da empresa está fora da faixa dela e o ponto foi para a grafia parecida, a
   0,5 a 2 km. Os 18 do vizinho pelo bairro caíram na rua de mesmo nome (0 erro). Nos 32 de grafia aproximada, 4 erros
   (12,5%).
4. **Pontuação.** O nível 2 vale 12 pontos e o nível 3 (CEP) vale 8. O +4 aparece na explicação da pontuação e no
   tooltip do perfil como "Na rua (aproximado)", e está no README.
5. **Carga mensal.** O passo de geocodificação virou um passo próprio com `timeout-minutes: 90`. `localizar` grava em
   `.tmp` e só troca o nome quando termina; se falhar ou estourar a memória, os passos seguintes e a publicação não
   rodam. Crédito "Fonte: IBGE, CNEFE, Censo 2022" no site, junto do crédito do OpenStreetMap, e no README.
6. **Nominatim.** O log de cada execução traz `fila_so_niveis_3_a_5` e `reducao_esperada_nivel2_dia: 1000`, só
   contadores. O limite de 1 req/s e o teto diário não mudaram.

## Segunda revisão: grafia aproximada mais restrita (01/01/2027)

Regras atuais em src/geomarket/geo.py (cnefe-fuzzy-3):

- A rua de mesmo nome vem sempre antes da grafia aproximada: número igual, número vizinho e centro da rua.
- Não há grafia aproximada quando o nome da rua, na empresa ou no CNEFE, contém número: algarismos, numerais e ordinais
  por extenso, ou algarismos romanos comuns. O casamento exato dessas ruas continua valendo.
- Continua só dentro do mesmo CEP, com Jaro-Winkler >= 0,95, sem empate e nunca no nível 1.
- Só sobe para o nível 2 ("Na rua (aproximado)") se todas as condições valem:
  - a melhor rua tem vantagem de pelo menos 0,02 sobre qualquer outra rua do mesmo CEP;
  - a empresa informa o número do imóvel, e o ponto escolhido tem número igual ou com diferença de até 100;
  - quando a empresa informa o bairro, o ponto escolhido está num bairro igual ou parecido (Jaro-Winkler >= 0,85);
  - não existe rua com o mesmo nome no CEP;
  - os dois nomes têm as mesmas palavras em quantidade, cada palavra é parecida (Jaro-Winkler >= 0,80) e não há troca
    de masculino para feminino ou o inverso; diferença só de espaços é aceita.
- O casamento duvidoso é descartado e a empresa segue para o centro do CEP (3), o bairro (4) ou o município (5), exatamente
  como ficaria sem grafia aproximada. A geocodificação mensal não consulta a base anterior.
- Pessoa natural (incluindo natureza 2135) continua limitada a bairro ou pior.

Amostras aleatórias novas, só de pessoas jurídicas do AC localizadas por grafia aproximada, conferidas uma a uma pelo
nome da rua, número, CEP e bairros próximos. Cada amostra excluiu as empresas das amostras anteriores desta revisão.

| etapa | amostra | erros claros | duvidosos |
|---|---:|---:|---:|
| só bloqueio de nomes com número | 50 | 5 (10%) | 4 (8%) |
| primeira versão das regras de confiança | 50 | 0 | 3 (6%) |
| regras finais | 50 | 0 (0%) | 1 (2%) |

Na primeira destas amostras, os 5 erros claros foram pontos em outra rua ou muito distantes: 3 em que existia a rua de
mesmo nome e 2 em outro bairro, a mais de 25 km. Os duvidosos foram sobrenome ausente, bairro diferente e nome curto.
Na segunda, os duvidosos foram sobrenome adicional, ponto escolhido em outro bairro e troca de masculino/feminino.
Na final, o único duvidoso troca um primeiro nome por outro parecido; o CEP e o bairro são compatíveis. Ele continua
no nível 2, porque as regras automáticas não distinguem todos os nomes próprios diferentes.

No pacote privado do AC (23.257 PJ), restaram 199 PJ localizadas por grafia aproximada, contra 398 depois do bloqueio
de nomes com número. Nenhuma pessoa natural ficou nos níveis 1 a 3. SP não foi rodado de novo com estas regras.

Trava de importação: src/geomarket/importar_geo_diff.py só gera SQL se a validação registrada em
src/geomarket/validacao_cnefe.json tiver pelo menos 50 casos, até 2% de erros claros e a assinatura das regras atuais.
Se a geocodificação mudar, é preciso fazer outra amostra. Cada lote gerado começa com o INSERT em admin_auditoria.
A validação foi feita apenas no AC.
