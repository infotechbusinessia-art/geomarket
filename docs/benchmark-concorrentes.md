# Benchmark de concorrentes

Pesquisa feita em 31/12/2026 para a revisão do Geo Market (Fase 1). O plano técnico que sai daqui está em [plano-revisao-opus.md](plano-revisao-opus.md).

## 1. Resumo

1. **Os concorrentes de CNPJ vendem a mesma matéria-prima** (cadastro da Receita). Eles se separam pela qualidade do contato, pelo fluxo de trabalho depois da busca e pelo preço.
2. **O Geo Market já tem o que não encontramos em nenhum deles**: mapa com setor censitário, consumo estimado pela POF, participação de mercado e desconto automático de quem já é cliente. Isso está escondido em uma interface que mostra só cinco empresas de exemplo por busca.
3. **O que mais falta é o básico do setor**: lista navegável de resultados, filtros sempre visíveis com contagem, perfil da empresa, situação de cada lead e explicação da pontuação.
4. **Há espaço no subtipo.** Os filtros dos concorrentes de CNPJ param no CNAE, e um avaliador da Speedio reclama justamente disso. O Google Maps tem categoria fina, mas os termos dele proíbem copiar os dados. Classificar pelo nome da empresa e pelo próprio site dá esse filtro sem depender do Google.

## 2. Como foi pesquisado e o que não deu para confirmar

Cada afirmação leva um selo:

| Selo | Significado |
| --- | --- |
| **[O]** | Página oficial do produto, lida |
| **[T]** | Página de terceiros, lida. Às vezes é de um concorrente, e isso está dito |
| **[B]** | Só o resumo do buscador. A página não abriu ou não foi aberta. Confiança menor |

Limites da pesquisa:

- `econodata.com.br`, `casadosdados.com.br`, `cnpj.biz` e a central de ajuda da Apollo **recusaram a leitura automática**. Usamos as páginas que abriram em outros endereços oficiais (`help.econodata.com.br`, `docs.casadosdados.com.br`) e, na falta delas, terceiros.
- **Nenhum produto foi testado com login.** O que se diz de interface vem de documentação, não de uso.
- "Não encontrado" quer dizer que as fontes lidas não falam do assunto. Não prova que o produto não tem.
- Preços mudam. Confira antes de usar em material de venda.

## 3. Concorrentes

### 3.1 Econodata

- **Busca:** plano Premium com mais de 60 filtros, tags e "calculadora de mercado" [T: B2B Stack]. Filtros por CNAE, porte, localização, faturamento presumido e regime tributário [B]. Assistente que recebe o público-alvo em português [B].
- **Listas:** é o melhor fluxo entre os brasileiros. O Painel de Prospecção tem uma barra de progresso com **Pendente, Em contato, Qualificada e Desqualificada**, tabela com seleção em massa, tags, notas, responsável e percentual concluído [O].
- **Exportação:** Excel, CSV ou integração, com filtro por situação antes de exportar [O].
- **Contato:** e-mails e telefones validados [T]; nota de assertividade por contato [B].
- **Preço:** sob consulta [T]. Nota 4,7 com 989 avaliações no B2B Stack [B].
- **Lição:** a lista comprada não é o fim. O cliente precisa trabalhar os leads.

### 3.2 Speedio

- **Busca:** mais de 80 filtros por atividade, porte e localização; "clientes similares" a partir dos melhores clientes [O].
- **Base declarada:** 25 milhões de empresas ativas, 17 milhões de decisores, 20 milhões de telefones [O].
- **Preço público:** R$ 719/mês por 300 empresas, R$ 1.079 por 500, R$ 1.379 por 1.000 [O]. São cerca de R$ 1,40 a R$ 2,40 por empresa.
- **Reclamações:** filtros poderiam refinar melhor o público e dados incompletos em alguns segmentos [T]; falta de filtro por segmento além do CNAE [B]. Um usuário elogia a remoção de telefones de contador [B].
- **Lição:** o subtipo responde a uma queixa real, e o aviso de contato de contador, que já temos, tem valor e deve aparecer mais.

### 3.3 CNPJ.biz

- **Busca:** CNAE principal e secundário, natureza jurídica, porte, cidade ou região e data de abertura [T].
- **Fluxo:** virou CRM, com funil visual, tags, WhatsApp e assistente de IA [T].
- **Listas:** prévia antes de gastar crédito; 1 crédito por CNPJ, gasto no download; créditos não vencem [T; parte vem de um concorrente que cita a central de ajuda].
- **Fraqueza:** o crédito é gasto mesmo que o contato venha vazio [T, de um concorrente].
- **Lição:** nossa regra de só cobrar o nível maior quando o dado existe é melhor. Precisa estar escrita na tela de compra.

### 3.4 Casa dos Dados

- **Busca:** a API oficial documenta os filtros mais completos do cadastro: texto exato ou por radical em razão social e fantasia, CNAE principal e secundário, natureza, situação, matriz ou filial, CEP, bairro, DDD, abertura por período ou últimos dias, faixa de capital, MEI, Simples e porte [O].
- **Qualidade:** `somente_celular`, `somente_fixo`, `excluir_email_contab` e `excluir_empresas_visualizadas` [O].
- **Preço:** cerca de R$ 0,01 por CNPJ avulso, planos a partir de R$ 29,90/mês, exportação em CSV [T, de um concorrente].
- **Lição:** o cadastro puro virou commodity. Não dá para competir em preço por CNPJ; o valor está no enriquecimento, no mapa e no mercado.

### 3.5 Apollo

- **Busca:** mais de 65 atributos, perfis salvos de cliente ideal e sinais de intenção de compra [O].
- **Pontuação:** de 0 a 100, com faixas (excelente, bom, regular), e **passar o mouse mostra os fatores** [B]. A página de produto confirma nota com critérios transparentes e filtro por nota [O].
- **Situação dos dados:** filtros por situação do e-mail e por situação do enriquecimento [B].
- **Listas:** busca salva com alerta de novos resultados [O]; ao exportar, escolhe-se todos os e-mails ou só os verificados [B].
- **Lição:** nota sem explicação não convence. Situação do dado é filtro, não rodapé.

### 3.6 LinkedIn Sales Navigator

- **Busca:** mais de 40 filtros de pessoas e busca separada de contas; "Spotlights" são atalhos de sinais, como mudança de emprego [O].
- **Listas:** salvar conta em lista existente ou nova; busca salva avisa quando há resultado novo; a lista vira filtro de outra busca [O].
- **Lição:** atalhos de sinal ("abriu este mês", "tem cardápio", "sem dívida") são mais rápidos que um formulário.
- **Não se aplica:** o produto gira em torno de pessoas. Nós não tratamos sócio nem funcionário.

### 3.7 Extratores do Google Maps (Outscraper e Apify)

- **Entrada:** categoria e local [O]; a Apify aceita também polígono e círculo [O].
- **Campos:** categoria e subtipos, link do cardápio, faixa de preço, nota, quantidade de avaliações e horário [O].
- **Enriquecimento:** e-mail e redes sociais lidos do site da empresa [O].
- **Exportação:** CSV, Excel, JSON e outros [O].
- **Preço:** de US$ 1 a US$ 3 por mil registros [O].
- **Limite legal:** os termos do Google Maps Platform (item 3.2.3) proíbem extrair, armazenar e copiar nomes, endereços e avaliações para uso fora do serviço [O].
- **Lição:** copiar o **formato da ficha** (categoria fina, cardápio, preço, nota, horário), não a fonte. Tiramos isso do site da própria empresa.

### 3.8 Referências próximas

- **CNPJá:** 39 filtros em 8 grupos, atualização imediata da tabela, contador de filtros no botão e tipo de e-mail (corporativo, gratuito, contabilidade) [O]. A exportação mostra o custo antes de confirmar [O].
- **EmpresAqui:** de R$ 139,90 a R$ 199,90 por mês no plano anual, ou de R$ 299,90 a R$ 499,90 no mensal. Listas e enriquecimento só no plano mais caro [O].

## 4. Matriz comparativa

✔ tem · ◐ parcial · ✘ não tem · — não encontrado nas fontes lidas

| Recurso | Geo Market hoje | Econodata | Speedio | CNPJ.biz | Casa dos Dados | Apollo | Sales Navigator | Extratores do Maps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Filtro por CNAE ou setor | ✔ | ✔ | ✔ | ✔ | ✔ | ◐ setor | ◐ setor | ◐ categoria |
| **Subtipo fino (pizzaria, sushi…)** | ✘ | — | ✘ (queixa) | — | ◐ texto no nome | — | — | ✔ |
| Porte, idade, contato | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✘ |
| Raio ou área desenhada | ✔ | — | — | — | — | — | — | ✔ (Apify) |
| Setor censitário e consumo POF | ✔ | — | — | — | — | — | — | — |
| Lista navegável de resultados | ✘ (5 exemplos) | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Perfil da empresa | ◐ só ponto no mapa | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Pontuação do lead | ✔ | ◐ do contato | — | — | — | ✔ | — | — |
| Pontuação explicada | ✘ | — | — | — | — | ✔ | — | — |
| Situação do enriquecimento visível | ✘ | — | — | — | — | ✔ | — | — |
| Aviso de contato do contador | ✔ no arquivo | — | ✔ | — | ✔ | — | — | — |
| Busca salva | ✔ | — | — | — | — | ✔ | ✔ | — |
| Alerta de novos resultados | ◐ contagem no site | — | — | — | — | ✔ | ✔ | — |
| Situação do lead (funil simples) | ✘ | ✔ | — | ✔ | — | ✔ | ◐ listas | — |
| Tirar quem já é cliente | ✔ | — | — | — | ✔ por CNPJ | — | — | — |
| Só cobra pelo dado que existe | ✔ | — | — | ✘ | — | ◐ | — | — |
| Exportar Excel e CSV | ✔ | ✔ | — | ✔ Excel | ◐ CSV | ✔ CSV | — | ✔ |
| Preço público | ✔ | ✘ | ✔ | ✘ | ✔ | — | — | ✔ |

## 5. Melhores práticas que valem para nós

**Filtros.** Grupos sempre visíveis no computador; no celular, painel que sobe de baixo com botão fixo "Ver 1.234 empresas". Cada filtro ligado vira uma etiqueta removível. Atalhos de sinal ficam no topo.

**Cartão do lead.** Três coisas em cinco segundos: o que é (subtipo), onde fica e que contato tem. A nota aparece com a faixa em palavra, nunca só o número ou a cor.

**Perfil.** Resumo no topo e blocos separados: identificação, contato, o que vende, reputação, regularidade, local e mercado. Cada bloco diz **a fonte e a data**.

**Listas.** Quatro situações bastam. Ação em massa no celular é seleção por toque com barra fixa embaixo.

**Exportação.** Mostrar o custo e o que vem antes de confirmar.

**Situação do enriquecimento.** Diferenciar "não procuramos ainda", "procuramos e não achamos" e "achamos". Hoje os três casos parecem iguais.

## 6. O que vamos trazer

| # | Prática | De quem | Como fica no Geo Market | Fase |
| --- | --- | --- | --- | --- |
| 1 | Subtipo fino como filtro | Extratores do Maps | Classificador pelo nome e pelo site, com confiança | 2 |
| 2 | Ficha com cardápio, preço e horário | Extratores do Maps | Lido do site da empresa, com fonte e data | 2 |
| 3 | Situação do enriquecimento | Apollo | Quatro estados por frente, no admin e no perfil | 2 e 3 |
| 4 | Lista navegável | Todos | Lista inteira a partir dos dados públicos anônimos que o navegador já baixa | 3 |
| 5 | Filtros visíveis, etiquetas e contagem | CNPJá | Coluna fixa no computador, painel no celular | 3 |
| 6 | Nota explicada | Apollo | "Por que 78?" com os fatores da fórmula atual | 3 |
| 7 | Atalhos de sinal | Sales Navigator | "Abriu este mês", "Com cardápio", "Com celular", "Sem dívida encontrada" | 3 |
| 8 | Perfil da empresa | Todos | Tela própria, com blocos bloqueados antes da compra | 3 |
| 9 | Situação do lead | Econodata | Novo, Em contato, Cliente, Sem interesse, Contato errado | 3 |
| 10 | Contato do contador em destaque | Casa dos Dados, Speedio | Etiqueta na lista e filtro "sem contato de contador" | 3 |
| 11 | Custo antes de confirmar | CNPJá | Resumo por nível com "você só paga pelo que existe" | 3 |

### O que não vamos copiar

| Prática | Motivo |
| --- | --- |
| Dados de sócios, decisores e funcionários | Regra do projeto: nenhum dado de sócio pessoa física |
| Busca pelo nome do sócio | Mesma regra |
| Copiar dados do Google Maps, Instagram, Linktree ou iFood | Termos ou `robots.txt` contra coleta automática, ou termos que não conseguimos ler. Detalhes no plano, seção 4.3 |
| Disparo de WhatsApp ou e-mail | Custo, risco de spam e fora do propósito |
| "Contato validado" | Não testamos contatos. Prometer isso seria falso |
| Faturamento presumido | Sem fonte aberta por empresa. O porte da Receita já aparece como é |
| Integração com CRM | Exige contas novas. O CSV já é aceito na importação de CRMs |

## 7. Posicionamento sugerido

> "Diga o que você vende. Mostramos no mapa quem compra, que tipo de negócio é e quanto a região consome. Você só paga pelo dado que existe."

Contra a Casa dos Dados, não brigar por preço de cadastro. Contra Econodata e Speedio, destacar preço público, compra avulsa, mapa e consumo. Contra os extratores, destacar CNPJ, situação cadastral e origem aberta dos dados.

## 8. Fontes

Lidas:

- Econodata: [Painel de Prospecção](https://help.econodata.com.br/pt/article/painel-de-prospeccao-1kkhe5s/) · [planos no B2B Stack](https://www.b2bstack.com.br/product/econodata/planos-e-precos)
- Speedio: [site](https://speedio.com.br/) · [B2B Stack](https://www.b2bstack.com.br/product/speedio)
- CNPJ.biz: [AppReview](https://appreview.com.br/cnpj-biz-vale-a-pena-review/) · [SphereScout, concorrente](https://www.spherescout.io/pt/compare/cnpj-biz/)
- Casa dos Dados: [documentação da API](https://docs.casadosdados.com.br/pesquisa-avan%C3%A7ada-de-empresas-16579062e0) · [LeadJet, concorrente](https://leadjet.com.br/casa-dos-dados/)
- Apollo: [Prospect](https://www.apollo.io/product/prospect)
- LinkedIn: [How to use Sales Navigator](https://business.linkedin.com/sell/sales-navigator/how-to-use)
- Extratores: [Outscraper](https://outscraper.com/google-maps-scraper/) · [Apify](https://apify.com/compass/crawler-google-places) · [termos do Google Maps Platform](https://cloud.google.com/maps-platform/terms)
- CNPJá: [filtros](https://cnpja.com/docs/search/filters.md) · [exportação](https://cnpja.com/docs/lists/export.md)
- EmpresAqui: [planos](https://www.empresaqui.com.br/planos)

Só pelo resumo do buscador:

- Apollo: [pontuação](https://support.apollo.io/hc/en-us/articles/360003376912-Scoring-Engine-Overview) · [filtros](https://knowledge.apollo.io/hc/en-us/articles/4412665755661-Use-Search-Filters-to-Find-Prospects) · [registros salvos](https://knowledge.apollo.io/hc/en-us/articles/42619944596237-Manage-Saved-Records-in-Apollo)
- Econodata: [plataforma](https://www.econodata.com.br/prospectar-plataforma)
- Speedio: [avaliações no B2B Stack](https://www.b2bstack.com.br/product/speedio/avaliacoes?page=83)
