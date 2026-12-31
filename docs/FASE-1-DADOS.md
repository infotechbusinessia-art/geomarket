# Fase 1: dados do Brasil

Base de **novembro de 2026**, com os 27 estados. Medido na VM (4 núcleos, 15 GB de memória) em 31/12/2026.
A Receita já publicou dezembro completo; ficou novembro, como pedido. O robô mensal pega o mês mais novo.

## Resultado

| | Empresas |
|---|---:|
| Ativas na Receita | 28.573.275 |
| MEI (só contagem, nunca vendido) | 13.932.268 |
| Empresário individual (sem nome, contato, rua ou número) | 3.680.150 |
| Pessoa jurídica | 10.960.857 |
| **À venda** | **14.641.007** |
| À venda em alimentação fora de casa (CNAE 56) | 613.334 |
| MEI em alimentação fora de casa | 1.211.986 |

Das empresas à venda, 9.988.832 têm telefone e 9.374.922 têm e-mail. Em 2.612.558 o telefone se repete em dez ou mais
empresas e em 2.911.576 o e-mail tem cara de contador: as duas situações saem marcadas no arquivo.
3.379.206 usam e-mail de domínio próprio, que é o ponto de partida para achar o site na fase 3.

Ficam fora da busca 7.721 empresas (0,05%): 7.686 sem atividade informada na Receita (código 8888888) e 35 com
código CNAE extinto.

## Por estado

Linhas é o que o navegador lê (anônimo); reservado é o arquivo cifrado com os contatos.

| UF | Ativas | MEI | Indiv. | Jurídicas | À venda | Alimentação | Linhas (MB) | Reservado (MB) | Montagem (s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| SP | 8.832.151 | 3.984.379 | 1.678.990 | 3.168.782 | 4.847.772 | 186.928 | 37.1 | 264.0 | 79 |
| MG | 2.974.449 | 1.556.766 | 264.564 | 1.153.119 | 1.417.683 | 62.513 | 15.0 | 87.7 | 34 |
| PR | 2.033.942 | 961.781 | 178.693 | 893.468 | 1.072.161 | 41.754 | 10.5 | 67.7 | 22 |
| RJ | 2.339.292 | 1.334.777 | 178.745 | 825.770 | 1.004.515 | 57.135 | 8.1 | 60.2 | 19 |
| RS | 1.777.043 | 866.765 | 186.774 | 723.504 | 910.278 | 36.151 | 9.5 | 54.8 | 20 |
| SC | 1.570.218 | 768.298 | 101.790 | 700.130 | 801.920 | 33.246 | 8.0 | 50.6 | 17 |
| BA | 1.292.930 | 654.076 | 151.871 | 486.983 | 638.854 | 27.219 | 6.5 | 37.6 | 16 |
| GO | 1.073.041 | 552.856 | 86.698 | 433.487 | 520.185 | 20.303 | 5.1 | 32.6 | 12 |
| CE | 771.102 | 375.638 | 102.477 | 292.987 | 395.464 | 18.030 | 3.7 | 22.5 | 9 |
| PE | 757.574 | 400.398 | 94.936 | 262.240 | 357.176 | 14.762 | 3.5 | 20.2 | 9 |
| MT | 582.071 | 278.573 | 66.297 | 237.201 | 303.498 | 12.165 | 3.0 | 19.0 | 7 |
| PA | 528.320 | 245.789 | 73.065 | 209.466 | 282.531 | 12.400 | 2.8 | 16.9 | 8 |
| ES | 625.968 | 348.664 | 51.150 | 226.154 | 277.304 | 12.801 | 2.7 | 17.1 | 7 |
| DF | 491.557 | 218.057 | 38.222 | 235.278 | 273.500 | 13.680 | 1.8 | 17.8 | 6 |
| MA | 384.831 | 153.109 | 72.152 | 159.570 | 231.722 | 8.048 | 2.4 | 12.8 | 7 |
| MS | 387.168 | 189.670 | 45.361 | 152.137 | 197.498 | 8.600 | 2.0 | 12.4 | 6 |
| PB | 357.565 | 182.021 | 48.157 | 127.387 | 175.544 | 7.050 | 1.8 | 9.9 | 6 |
| AM | 296.733 | 139.878 | 49.712 | 107.143 | 156.855 | 7.091 | 1.4 | 9.1 | 5 |
| RN | 315.095 | 159.412 | 46.245 | 109.438 | 155.683 | 6.836 | 1.7 | 8.8 | 6 |
| PI | 242.898 | 103.083 | 45.912 | 93.903 | 139.815 | 5.386 | 1.6 | 7.7 | 6 |
| AL | 239.845 | 124.993 | 35.565 | 79.287 | 114.852 | 5.857 | 1.2 | 6.5 | 5 |
| TO | 184.173 | 89.419 | 18.284 | 76.470 | 94.754 | 3.378 | 1.1 | 6.0 | 5 |
| RO | 176.629 | 84.641 | 19.679 | 72.309 | 91.988 | 3.911 | 1.0 | 5.8 | 4 |
| SE | 177.907 | 90.374 | 18.063 | 69.470 | 87.533 | 3.625 | 0.9 | 5.3 | 4 |
| AC | 56.072 | 23.278 | 9.527 | 23.267 | 32.794 | 1.500 | 0.3 | 1.9 | 3 |
| AP | 52.963 | 20.622 | 8.950 | 23.391 | 32.341 | 1.524 | 0.3 | 2.0 | 3 |
| RR | 51.738 | 24.951 | 8.271 | 18.516 | 26.787 | 1.441 | 0.3 | 1.6 | 2 |

## Tamanhos

| Parte | Arquivos | MB |
|---|---:|---:|
| Contatos cifrados (`privado/`) | 3.318 | 859 |
| Áreas do mapa: setores e municípios (`areas/`, PMTiles) | 686 | 180 |
| Pontos do mapa (`pontos/`, PMTiles) | 563 | 147 |
| Linhas anônimas (`l/`) | 467 | 119 |
| Bairros e setores por município (`m/`) | 440 | 61 |
| Etiquetas para reconhecer clientes (`t/`) | 44 | 59 |
| Índices, estados e listas | 2.350 | 17 |
| **Total** | **7.868** | **1.441** |

O maior arquivo tem 2 MB (limite do Workers grátis: 25 MiB por arquivo e 20 mil arquivos por versão). Ou seja: o Brasil
inteiro cabe nos arquivos do próprio deploy. Mesmo assim, em produção os contatos ficam melhor no repositório privado do
GitHub, porque lá os meses anteriores continuam disponíveis para quem já comprou.

## Tempo

| Passo | Segundos |
|---|---:|
| Receita: ler 8,2 GB em ZIP, classificar e aplicar as regras | 408 |
| Localizar 28,5 milhões de empresas no endereço do IBGE | 365 |
| Montar os pacotes dos 27 estados | 330 |
| Mapa de pontos e juntar tudo | 273 |

O IBGE (5,5 GB) é baixado e processado uma vez só. O robô mensal parte do resultado pronto.

## Consumo, renda e concorrência

- **POF 2024-2025**, dos microdados: gasto por UF e 7 classes de renda em 36 categorias. Conferido em 1.296 células das
  tabelas publicadas por UF; a maior diferença é de R$ 0,005. Os valores são de **maio de 2025** (confirmado no deflator
  dos microdados) e são levados até o mês da base pelo IPCA de cada categoria.
- **Quilos por pessoa**: POF 2017-2018, a última com aquisição alimentar em quilos.
- **Setores censitários**: 468.097, com população ajustada para a estimativa de 2026 (214.205.968 pessoas) e famílias por
  classe estimadas da renda do responsável e da renda por área de ponderação. Nas 14.270 áreas, 80% ficam a até 11,7% da
  renda observada: é essa margem que vira a faixa mostrada ao cliente.
- **CEMPRE 2024**: compradores somam de 0,75 a 0,87 do que a Receita tem e concorrentes de 0,91 a 1,06 na maioria das
  categorias. Fica abaixo em refeição fora (0,74), lanches (0,78), bar (0,80) e salão (0,41), onde há muito CNPJ ativo sem
  operação.

## Conferência

- **Amostra validada de SP**: as 2.661 empresas estão todas na base do Brasil como vendáveis. São 575 individuais e 2.086
  jurídicas, contra 573 e 2.088: dois "Produtor Rural (Pessoa Física)" agora também são protegidos. Telefone caiu de 1.554
  para 1.442 e e-mail de 1.295 para 1.290 porque a limpeza ficou mais rígida (DDD, repetidos e formatos inválidos).
- **Regras de dados** zeradas em toda carga; se uma falhar, nada é publicado: MEI vendável, CPF em nome, contato de pessoa
  natural, dígito verificador errado, CNPJ repetido e UF diferente do município.
- **Arquivos públicos** varridos atrás de CNPJ, CPF, e-mail e telefone: nenhum achado.
- Uma empresa do país (UF SC com município do Pará) parou a primeira montagem. Agora vale a UF do município.

## Como rodar

```bash
pip install -e .            # Python 3.12 ou mais novo; precisa também de tippecanoe
python -m geomarket tudo    # baixa, processa e monta em ~/geomarket-dados; repetir continua de onde parou
python -m geomarket publicar  # envia para a release do repositório privado
```

O robô é `.github/workflows/monthly-etl.yml`: roda todo dia entre 10 e 28, e só trabalha se houver mês novo na Receita.
O pipeline antigo (`src/cnpj_etl`, amostra de SP) foi removido.

## Situação por item

| Item | Situação |
|---|---|
| 1.1 a 1.3 | Feito |
| 1.4 Atualização mensal | Feito e ensaiado contra um GitHub simulado; falta criar os repositórios para rodar de verdade |
| 2.1 a 2.12 | Feito |
| 2.13 Consumo aparente e demanda institucional | Não feito: a lista marca como "depois" |
| 2.14 Vigiar o FTP do IBGE | Fase 3, junto dos robôs |
