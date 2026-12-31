# Plano da revisão — Fases 2 e 3

Escrito em 31/12/2026 sobre o commit `14e7f27`. Nenhum código foi alterado na Fase 1. A pesquisa de concorrentes está em [benchmark-concorrentes.md](benchmark-concorrentes.md).

- **Fase 2:** dados e servidor (correções, classificador, cardápio, IA resiliente, D1, API).
- **Fase 3:** interface (comprador e admin).

## 1. O que a revisão encontrou

### 1.1 Problemas a corrigir antes de qualquer recurso novo

Os itens marcados com **R** foram reproduzidos nesta revisão com o código atual. Os demais saem da leitura do código.

| # | Problema | Onde | Efeito |
| --- | --- | --- | --- |
| P1 | O deploy **apaga o D1** quando a versão do schema muda | `scripts/deploy-package/deploy.mjs:214` | Subir o schema 5 com o script atual apagaria contas e compras. Contraria a regra "nunca resetar" |
| P2 | O enriquecimento **não chega à base vendida**: o robô publica `atual.parquet.aes` e a carga mensal baixa `atual.parquet` | `.github/workflows/monthly-etl.yml:88` | A carga segue com "Sem enriquecimento ainda" e nada aparece para o comprador |
| P3 | **R** Jobs de UF em paralelo leem e regravam o mesmo arquivo | `enriquecimento.yml` (`max-parallel: 4` e `--clobber`) | O último a terminar apaga o resultado dos outros. O contador da Tavily sofre o mesmo e pode passar do teto real |
| P4 | **R** A amostra é sempre a mesma: não há exclusão de quem já foi processado | `orquestra.py`, `carregar_amostra` | Os robôs repetem as mesmas 80 empresas por UF. A cobertura não cresce |
| P5 | **R** A palavra "menu" em qualquer site vira "tem cardápio" | `c_ia.py`, `_heuristica` | Um site de contabilidade foi marcado com cardápio. Isso liga o nível Vertical, que custa 8 créditos |
| P6 | A frente C pode consumir o tempo do job: 15 sites × 7 modelos × 90 s + Groq = cerca de 172 min, com limite de 180 | `c_ia.py`, `_chamar_gemini` | Compatível com a falha de 31/12. Não vi o log dela, então é a causa provável, não confirmada |
| P7 | Se o job morre, perde também o que A e B já tinham achado, porque o envio vem no fim | `enriquecimento.yml` | Falha de IA derruba dados que não dependem dela |
| P8 | **R** JSON-LD com `@graph` é ignorado, e `hasMenu` em objeto é gravado como texto de dicionário | `b_sites.py`, `ler_schema` | Perde a melhor fonte gratuita de cardápio |
| P9 | **R** CNPJ alfanumérico perde as letras no enriquecimento | `esquema.py`, `a_lote.py`, `b_sites.py`, `c_ia.py`, `d_reputacao.py` | O dado iria para um CNPJ que não existe. O resto do sistema já aceita o formato novo |
| P10 | O limite por minuto das rotas usa o caminho exato | `apps/api/src/index.ts`, `TETOS` | Rota com CNPJ no endereço ficaria sem teto próprio |
| P11 | A Tavily gasta até 192 buscas por dia (12 jobs de 15 mais o autoteste) | `d_reputacao.py` | O teto de 900 acaba em cerca de 5 dias, e a frente D para até o mês seguinte |
| P12 | O robô só olha alimentação (7 CNAEs) | `orquestra.py`, `FOOD` | Os outros grupos nunca são enriquecidos |

O pedido cita 28 UFs, mas o Brasil tem 27. É provável que o 28º seja o job `escolher`, que monta a lista.

### 1.2 Linha de base dos testes

| Conjunto | Resultado |
| --- | --- |
| `apps/api` | 58 de 58 |
| `packages/core`, `mercado`, `reputacao` e `apps/web` | 68 de 68 (31, 7, 12 e 18) |
| `tests/geomarket` (Python) | **52 de 53** |

`test_c_reusa_html_de_b_e_cai_no_groq` **já falhava antes desta revisão**: o HTML do teste tem 7 letras e o código passou a exigir 40 no commit `97c9a21`. A correção entra na Fase 2, no texto do teste.

`pnpm` não roda neste ambiente (permissão do corepack). Os testes foram chamados direto pelo `vitest`, e os de Python em um ambiente temporário fora do repositório. O teste de ponta a ponta no navegador não foi executado.

### 1.3 O que está bom e não muda

- Busca no navegador sobre arquivos estáticos anônimos: rápida e quase sem custo de Worker.
- Contatos cifrados, lidos por bloco só na compra.
- Remoção de CPF, nome e contato de pessoa natural já na origem (`receita.py`), com verificação que impede a publicação.
- Cotas, corte da conta, etiquetas de deduplicação e cobrança só do nível que existe.

## 2. Princípios

1. **Determinístico primeiro, IA por último.** Regra e dado estruturado resolvem a maior parte. A IA só entra em dúvida e dentro do orçamento.
2. **IA nunca é motivo de falha.** Sem IA, o resultado é "pendente", não "erro".
3. **Todo dado tem fonte, data e situação.**
4. **Na dúvida, não afirmar.** "Não identificado" é melhor que um subtipo errado, sobretudo porque afeta o preço.
5. **Nada público identifica empresa.** O arquivo anônimo ganha o subtipo e mais nada.

## 3. Classificador de subtipo

### 3.1 Peças

| Peça | Caminho | Papel |
| --- | --- | --- |
| Dicionário | `data/ref/subtipos.json` | Única fonte da taxonomia e das regras, com `versao` |
| Motor Python | `src/geomarket/subtipo.py` | Classifica a base na carga e nos robôs |
| Motor TypeScript | `packages/core/src/subtipo.ts` | Admin ("testar nome") e consultor ("pizzarias em Campinas") |
| Vetores | `fixtures/subtipos/vetores.json` | Entradas e saídas esperadas, lidas pelos testes dos **dois** lados |
| Lista pública | `dados/{pasta}/subtipos.json` | Só id, nome, grupo e CNAEs, para o filtro. Sem as regras |

É o mesmo método já usado em `etiqueta.py` e `etiqueta.ts`: duas implementações e um vetor comum. As expressões ficam no subconjunto que Python e JavaScript tratam igual: texto já normalizado, só `A-Z0-9` e espaço, sem lookbehind.

### 3.2 Normalização, nesta ordem

1. Remover CPF embutido, com a mesma regra de `sem_cpf`. É o primeiro passo porque depende da pontuação.
2. Maiúsculas, sem acento, `&` vira ` E `.
3. Pontuação vira espaço; espaços repetidos viram um.
4. Tirar do **fim** do nome, repetidamente: `LTDA`, `LIMITADA`, `ME`, `MEI`, `EPP`, `EIRELI`, `SLU`, `S A`, `SA`, `S S`, `CIA`.
5. Abrir abreviações: `REST`→`RESTAURANTE`, `LANCH`→`LANCHONETE`, `PAD`→`PADARIA`, `PANIF`→`PANIFICADORA`, `CHURR`→`CHURRASCARIA`, `SUPERM`→`SUPERMERCADO`, `MERC`→`MERCADO`, `HORTIF`→`HORTIFRUTI`, `FARM`→`FARMACIA`, `DROG`→`DROGARIA`, `ODONT`→`ODONTOLOGIA`, `VET`→`VETERINARIA`, `MEC`→`MECANICA`, `ALIM`→`ALIMENTOS`, `DISTRIB`→`DISTRIBUIDORA`, `MAT CONST`→`MATERIAL DE CONSTRUCAO`.
6. Descartar o que não diferencia: `COM`, `COMERCIO`, `SERV`, `SERVICOS`, `EMP`, `EMPREENDIMENTOS`, `IND`, `E`, `DE`, `DA`, `DO`.

`CONF` depende do grupo: confeitaria em alimentação, confecções em vestuário. O nome normalizado serve só para classificar. O nome exibido não muda.

### 3.3 Regra e pontuação

Cada regra tem `subtipo`, `termos`, `peso` (forte 85, médio 65, fraco 45) e, se preciso, `exceto`. **As regras só valem dentro dos CNAEs do grupo**, o que evita classificar "Pizza Motos" como pizzaria.

```text
pontos(subtipo) = maior (peso × campo)     fantasia 1,00 · site ou cardápio 0,95 · razão social 0,85
                + 10  se dois campos diferentes concordam
                + 5   se o CNAE da empresa é típico do subtipo
                limitado a 99

se só o CNAE indica            → confiança definida no CNAE (ex.: 4722901 açougue = 90)
se 1º − 2º < 15 pontos         → ambíguo: confiança limitada a 59
```

| Confiança | Nome | Uso |
| --- | --- | --- |
| 80 a 99 | Alta | Filtro do comprador |
| 60 a 79 | Média | Filtro do comprador, com "provável" no perfil |
| 1 a 59 | Baixa | Só no admin; entra na fila da IA |
| 0 | Não identificado | Aparece como a atividade do CNAE |

Limites da IA: no máximo 75 de confiança, só escolhe entre subtipos do grupo e nunca troca uma classificação alta. Correção manual do admin vale 100 e prevalece sobre tudo.

Exemplos que entram nos vetores (nomes inventados):

| Fantasia / razão social | CNAE | Esperado |
| --- | --- | --- |
| `PIZZARIA BELLA MASSA` / `BM ALIMENTOS LTDA` | 5611201 | `pizzaria`, 90 |
| vazio / `REST E CHURR GAUCHA LTDA ME` | 5611201 | `churrascaria`, 77 |
| `SABOR DA VILA` / `SV COMERCIO LTDA` | 5611201 | não identificado, 0 |
| `PIZZA BURGER` / vazio | 5611203 | ambíguo entre `pizzaria` e `hamburgueria`, até 59 |
| `CASA DE CARNES BOI BOM` | 4722901 | `acougue`, 90 ou mais |
| `PIZZA MOTOS` | 4543900 | `moto_oficina`, nunca `pizzaria` |
| `SUSHI E TEMAKI KENZO` | 5611201 | `japones_sushi`, 90 |
| `JOAO 123.456.789-09 LANCHES` | 5611203 | CPF removido, `lanchonete` |

### 3.4 Pessoa natural

Empresário individual chega ao pipeline sem razão social e sem fantasia. O subtipo dele sai **só do CNAE** (açougue, padaria, farmácia) e nunca do nome. MEI não é classificado.

### 3.5 Taxonomia, versão 1

O número é gravado em 1 byte no arquivo público. **Só se acrescenta**: número usado não muda de sentido nem é reaproveitado.

#### Alimentação fora do lar

CNAEs do grupo: 5611201, 5611203, 5611204, 5611205, 5612100, 5620101, 5620102, 5620103, 5620104, 4721102, 4721104, 1091102, 1053800

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 1 | `hamburgueria` | Hamburgueria | hamburgueria, burger, smash | |
| 2 | `pizzaria` | Pizzaria | pizzaria, pizza, esfiharia | |
| 3 | `churrascaria` | Churrascaria | churrascaria, rodizio, parrilla, grill | |
| 4 | `self_service_quilo` | Self-service e por quilo | self service, por quilo, kilo | |
| 5 | `japones_sushi` | Japonês e sushi | sushi, temaki, japones, lamen | |
| 6 | `chinesa` | Chinesa | chines, yakisoba, china box | |
| 7 | `arabe` | Árabe | arabe, esfiha, kebab, shawarma | |
| 8 | `italiana` | Italiana | cantina italiana, trattoria, massas | |
| 9 | `mexicana` | Mexicana | mexicano, taco, burrito | |
| 10 | `nordestina` | Nordestina | nordestino, baiao, tapioca, acaraje | |
| 11 | `mineira` | Mineira | mineiro, fogao a lenha | |
| 12 | `frutos_do_mar` | Frutos do mar | frutos do mar, peixada, camarao, moqueca | |
| 13 | `vegana_saudavel` | Vegana e saudável | vegano, vegetariano, saladas, fit | |
| 14 | `lanchonete` | Lanchonete | lanchonete, lanches, hot dog | 5611203 |
| 15 | `pastelaria_salgados` | Pastelaria e salgados | pastelaria, pastel, coxinha, salgados | |
| 16 | `espetinho` | Espetinho | espetinho, espeto, jantinha | |
| 17 | `marmitaria` | Marmitaria | marmita, marmitex, quentinha | 5620104 |
| 18 | `acai_sorveteria` | Açaí e sorveteria | acai, sorveteria, gelateria, picole | 1053800 |
| 19 | `cafeteria` | Cafeteria | cafeteria, cafe, coffee | |
| 20 | `padaria_confeitaria` | Padaria e confeitaria | padaria, panificadora, confeitaria | 4721102, 1091102 |
| 21 | `doceria_chocolateria` | Doceria e chocolateria | doceria, doces, chocolate, brigadeiro | 4721104 |
| 22 | `bar_boteco` | Bar e boteco | bar, boteco, botequim, petiscaria | 5611204 |
| 23 | `cervejaria_choperia` | Cervejaria e choperia | cervejaria, choperia, chopp, pub | |
| 24 | `bar_com_musica` | Bar com música | casa de shows, balada, karaoke | 5611205 |
| 25 | `buffet_eventos` | Bufê e eventos | buffet, festas, eventos | 5620102 |
| 26 | `refeicao_coletiva` | Refeição coletiva | cozinha industrial, refeicoes coletivas | 5620101, 5620103 |
| 27 | `ambulante_food_truck` | Food truck e ambulante | food truck, trailer, carrinho | 5612100 |
| 28 | `galeteria_frango` | Galeteria e frango assado | galeteria, frango assado, galeto | |
| 29 | `casa_de_sucos` | Casa de sucos | sucos, vitaminas | |

#### Mercados e alimentos

CNAEs do grupo: 4711301, 4711302, 4712100, 4721103, 4722901, 4722902, 4723700, 4724500, 4729601, 4729602, 4729699

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 35 | `supermercado` | Supermercado | supermercado | 4711302 |
| 36 | `hipermercado_atacarejo` | Hipermercado e atacarejo | hipermercado, atacarejo, atacadao | 4711301 |
| 37 | `mercearia_minimercado` | Mercearia e minimercado | mercearia, mercadinho, minimercado, armazem | 4712100 |
| 38 | `hortifruti` | Hortifrúti | hortifruti, sacolao, quitanda, frutas | 4724500 |
| 39 | `acougue` | Açougue | acougue, casa de carnes, boutique de carnes | 4722901 |
| 40 | `peixaria` | Peixaria | peixaria, pescados | 4722902 |
| 41 | `laticinios_frios` | Laticínios e frios | queijos, frios, laticinios | 4721103 |
| 42 | `produtos_naturais` | Produtos naturais | naturais, graos, suplementos, granel | |
| 43 | `emporio` | Empório | emporio, delicatessen | |
| 44 | `adega_bebidas` | Adega e bebidas | adega, bebidas, vinhos | 4723700 |
| 45 | `conveniencia` | Conveniência | conveniencia | 4729602 |
| 46 | `tabacaria` | Tabacaria | tabacaria, charutaria | 4729601 |

#### Farmácia e perfumaria

CNAEs do grupo: 4771701, 4771702, 4771703, 4772500, 4773300

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 50 | `farmacia_drogaria` | Farmácia e drogaria | farmacia, drogaria | 4771701 |
| 51 | `farmacia_manipulacao` | Farmácia de manipulação | manipulacao, magistral, formulas | 4771702 |
| 52 | `farmacia_homeopatica` | Farmácia homeopática | homeopatia, homeopatica | 4771703 |
| 53 | `perfumaria_cosmeticos` | Perfumaria e cosméticos | perfumaria, cosmeticos, maquiagem | 4772500 |
| 54 | `medicos_ortopedicos` | Artigos médicos e ortopédicos | ortopedia, produtos medicos | 4773300 |

#### Beleza e bem-estar

CNAEs do grupo: 9602501, 9602502, 9609205, 9609206

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 60 | `salao_beleza` | Salão de beleza | salao, cabeleireiro, hair | |
| 61 | `barbearia` | Barbearia | barbearia, barber, barbeiro | |
| 62 | `esmalteria` | Esmalteria | esmalteria, nail, manicure, unhas | |
| 63 | `clinica_estetica` | Clínica de estética | estetica, harmonizacao | 9602502 |
| 64 | `depilacao` | Depilação | depilacao, laser, depil | |
| 65 | `sobrancelhas_cilios` | Sobrancelhas e cílios | sobrancelha, cilios, lash, brow | |
| 66 | `spa_massagem` | Spa e massagem | spa, massagem, massoterapia | 9609205 |
| 67 | `tatuagem_piercing` | Tatuagem e piercing | tattoo, tatuagem, piercing | 9609206 |

#### Esporte e atividade física

CNAEs do grupo: 9313100, 8591100, 8592901, 9319199, 8650004

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 70 | `academia` | Academia | academia, gym, musculacao, fitness | |
| 71 | `crossfit_funcional` | Crossfit e funcional | crossfit, box, funcional | |
| 72 | `pilates` | Pilates | pilates | |
| 73 | `yoga` | Yoga | yoga, ioga | |
| 74 | `artes_marciais` | Artes marciais | jiu jitsu, muay thai, karate, judo, boxe | |
| 75 | `natacao` | Natação | natacao, aquatica, swim | |
| 76 | `danca` | Dança | danca, ballet, dance | 8592901 |
| 77 | `quadras_arena` | Quadras e arenas | arena, beach tennis, futevolei, society | |

#### Animais

CNAEs do grupo: 4789004, 4771704, 7500100, 9609207, 9609208

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 80 | `pet_shop` | Pet shop | pet shop, pet, aquario | 4789004 |
| 81 | `banho_tosa` | Banho e tosa | banho e tosa, grooming | 9609208 |
| 82 | `clinica_veterinaria` | Clínica veterinária | veterinaria, clinica vet | 7500100 |
| 83 | `hospital_veterinario` | Hospital veterinário | hospital veterinario, 24h | |
| 84 | `hotel_creche_pet` | Hotel e creche para pets | hotel pet, day care, creche | 9609207 |
| 85 | `agropecuaria_racoes` | Agropecuária e rações | agropecuaria, racoes, casa do campo | 4771704 |

#### Automotivo

CNAEs do grupo: 4520001, 4520002, 4520003, 4520004, 4520005, 4520006, 4520007, 4520008, 4530703, 4530704, 4530705, 4541206, 4541207, 4543900

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 90 | `oficina_mecanica` | Oficina mecânica | oficina, mecanica, auto center | 4520001 |
| 91 | `auto_eletrica` | Autoelétrica | auto eletrica, baterias, injecao | 4520003 |
| 92 | `funilaria_pintura` | Funilaria e pintura | funilaria, lanternagem, martelinho | 4520002 |
| 93 | `borracharia_pneus` | Borracharia e pneus | borracharia, pneus | 4520006, 4530705 |
| 94 | `alinhamento` | Alinhamento e balanceamento | alinhamento, balanceamento, suspensao | 4520004 |
| 95 | `lava_rapido` | Lava-rápido e estética automotiva | lava rapido, lava jato, detailing | 4520005 |
| 96 | `som_acessorios` | Som e acessórios | som, insulfilm, acessorios | 4520007 |
| 97 | `tapecaria_automotiva` | Tapeçaria automotiva | capotaria, tapecaria | 4520008 |
| 98 | `autopecas` | Autopeças | autopecas, auto pecas | 4530703 |
| 99 | `desmanche_usadas` | Peças usadas | desmanche, ferro velho, usadas | 4530704 |
| 100 | `moto_oficina` | Oficina de motos | motos, moto | 4543900 |
| 101 | `moto_pecas` | Peças para motos | moto pecas | 4541206, 4541207 |

#### Saúde

CNAEs do grupo: 8630501, 8630502, 8630503, 8630504, 8630506, 8640202, 8640204, 8640205, 8640206, 8640207, 8650001, 8650002, 8650003, 8650004, 8650006

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 110 | `odontologia` | Odontologia | odonto, dental, sorriso, ortodontia | 8630504 |
| 111 | `clinica_medica` | Clínica médica | clinica medica, consultorio | 8630503 |
| 112 | `oftalmologia` | Oftalmologia | oftalmo, olhos, visao | |
| 113 | `dermatologia` | Dermatologia | dermato, pele | |
| 114 | `ortopedia` | Ortopedia | ortopedia, coluna | |
| 115 | `pediatria` | Pediatria | pediatria, infantil | |
| 116 | `cardiologia` | Cardiologia | cardio, coracao | |
| 117 | `vacinacao` | Vacinação | vacina, imunizacao | 8630506 |
| 118 | `laboratorio` | Laboratório | laboratorio, analises clinicas | 8640202 |
| 119 | `diagnostico_imagem` | Diagnóstico por imagem | imagem, raio x, ultrassom, tomografia | 8640204, 8640205, 8640206, 8640207 |
| 120 | `fisioterapia` | Fisioterapia | fisioterapia, fisio | 8650004 |
| 121 | `psicologia` | Psicologia | psicologia, terapia | 8650003 |
| 122 | `nutricao` | Nutrição | nutricao, nutri | 8650002 |
| 123 | `fonoaudiologia` | Fonoaudiologia | fono, fonoaudiologia | 8650006 |
| 124 | `enfermagem_home_care` | Enfermagem e home care | home care, enfermagem | 8650001 |

#### Moda

CNAEs do grupo: 4781400, 4782201, 4782202, 4783101, 4763602

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 130 | `moda_feminina` | Moda feminina | feminina, boutique, mulher | |
| 131 | `moda_masculina` | Moda masculina | masculina, alfaiataria | |
| 132 | `moda_infantil` | Moda infantil | infantil, kids, baby | |
| 133 | `moda_intima` | Moda íntima | lingerie, intima | |
| 134 | `fitness_praia` | Moda fitness e praia | fitness, praia, biquini | |
| 135 | `uniformes` | Uniformes | uniformes, epi, profissional | |
| 136 | `noivas_festa` | Noivas e festa | noivas, trajes, festa | |
| 137 | `brecho` | Brechó | brecho, desapego | |
| 138 | `calcados` | Calçados | calcados, sapataria, tenis | 4782201 |
| 139 | `bolsas_malas` | Bolsas e malas | bolsas, malas | 4782202 |
| 140 | `joias` | Joias e semijoias | joalheria, joias, semijoias | 4783101 |
| 141 | `artigos_esportivos` | Artigos esportivos | esportes, sports | 4763602 |

#### Construção

CNAEs do grupo: 4741500, 4742300, 4743100, 4744001, 4744002, 4744003, 4744004, 4744005, 4744006, 4744099, 4754703

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 150 | `material_construcao` | Material de construção | material de construcao, deposito | 4744099 |
| 151 | `tintas` | Tintas | tintas | 4741500 |
| 152 | `material_eletrico` | Material elétrico | eletrica, material eletrico | 4742300 |
| 153 | `material_hidraulico` | Material hidráulico | hidraulica, tubos, conexoes | 4744003 |
| 154 | `ferragens_ferramentas` | Ferragens e ferramentas | ferragens, ferramentas, parafusos | 4744001 |
| 155 | `madeireira` | Madeireira | madeireira, madeiras | 4744002 |
| 156 | `vidracaria` | Vidraçaria | vidracaria, vidros, box | 4743100 |
| 157 | `pisos_revestimentos` | Pisos e revestimentos | pisos, porcelanato, revestimentos | |
| 158 | `marmoraria` | Marmoraria | marmoraria, granitos, marmore | 4744006 |
| 159 | `areia_pedra_tijolo` | Areia, pedra e tijolo | areia, pedra, tijolos, telhas | 4744004 |
| 160 | `iluminacao` | Iluminação | iluminacao, lustres, led | 4754703 |
| 161 | `gesso_drywall` | Gesso e drywall | gesso, drywall, forro | |

#### Casa e serviços

CNAEs do grupo: 4754701, 4754702, 4753900, 4774100, 4761003, 4789002, 4752100, 8511200, 8512100, 8593700, 8599601, 8592903, 8599605, 5510801, 5510803, 5590601, 5590699

| Id | Subtipo | Nome | Termos principais | CNAE que já define |
| --- | --- | --- | --- | --- |
| 170 | `moveis` | Móveis | moveis | 4754701 |
| 171 | `moveis_planejados` | Móveis planejados | planejados, sob medida | |
| 172 | `colchoes` | Colchões | colchoes, sono | 4754702 |
| 173 | `eletrodomesticos` | Eletrodomésticos | eletro, refrigeracao | 4753900 |
| 174 | `otica` | Ótica | otica, oculos | 4774100 |
| 175 | `papelaria` | Papelaria | papelaria, livraria | 4761003 |
| 176 | `floricultura` | Floricultura | floricultura, flores, plantas | 4789002 |
| 177 | `celulares` | Celulares e acessórios | celular, cell, assistencia tecnica | 4752100 |
| 180 | `escola_infantil` | Escola infantil | creche, bercario, educacao infantil | 8511200, 8512100 |
| 181 | `escola_idiomas` | Escola de idiomas | idiomas, ingles, english | 8593700 |
| 182 | `autoescola` | Autoescola | autoescola, cfc | 8599601 |
| 183 | `escola_musica` | Escola de música | musica, conservatorio | 8592903 |
| 184 | `preparatorio` | Curso preparatório | concursos, vestibular, preparatorio | 8599605 |
| 190 | `hotel` | Hotel | hotel, resort | 5510801 |
| 191 | `pousada` | Pousada | pousada, chale | |
| 192 | `motel` | Motel | motel | 5510803 |
| 193 | `hostel` | Hostel | hostel, albergue | 5590601 |

Confiança padrão quando só o CNAE indica: 90 nas descrições exatas (açougue, peixaria, farmácia) e **65** nas genéricas: 5611203, 5611204, 5611205, 5620101, 5620104, 4721104, 4712100, 8630503, 9602502 e 4744099. O nome pode mudar o resultado nas genéricas.

### 3.6 Na carga mensal

1. `pacotes.py` classifica combinações distintas de CNAE e nome, só nos CNAEs da taxonomia.
2. O arquivo de linhas `l/{UF}/{n}.bin` ganha um **17º byte** com o id do subtipo, ou 0 quando a confiança é menor que 60.
3. `br.json` ganha `bytes_por_linha: 17`. Sem o campo, o leitor assume 16, e **a base atual continua abrindo**. Mudam juntos `abrirSegmento`, a alocação fixa `t.n * 16` em `lib/pacote.ts` e os testes.
4. `s/{UF}/{divisão}.json` ganha a contagem por subtipo, opcional, para mostrar números sem baixar as linhas.
5. Subtipo, confiança e origem vão no campo `extra` já existente do registro cifrado. As **29 colunas não mudam**.

Dois cuidados que evitam estragar compras feitas:

- **A ordem das linhas não pode mudar.** Os pedidos guardam o número da linha. O subtipo não entra no `ORDER BY`, e um teste compara a ordem antes e depois.
- **O cache dos dados é de um ano.** Republicar 2026-11 no mesmo endereço misturaria arquivos velhos e novos no navegador. `atual.json` já separa `versao` de `dados`, então a pasta passa a `/dados/2026-11-s5` e a versão segue `2026-11`.

### 3.7 Qualidade

- Pelo menos 200 vetores, com no mínimo um positivo e um negativo por subtipo, iguais nos dois motores.
- Relatório por carga: cobertura por grupo, distribuição da confiança e termos que mais aparecem nos não identificados.
- Meta de 95% de acerto na faixa alta, medida em 300 empresas conferidas à mão. **Ainda não dá para medir**: a base real não está neste ambiente.

## 4. Enriquecimento gratuito de cardápio e produtos

### 4.1 Ordem das fontes

Para de procurar assim que tiver o suficiente (5 itens ou um link de cardápio conferido).

| Passo | Fonte | IA? |
| --- | --- | --- |
| 1 | JSON-LD do site: `Menu`, `MenuSection`, `MenuItem`, `Restaurant`, `FoodEstablishment`, `LocalBusiness`, `Product`, `Offer`, `OfferCatalog`, com `@graph` e tipos em lista | Não |
| 2 | OpenGraph, `meta`, `title` e microdados | Não |
| 3 | Links do próprio site com `cardapio`, `menu`, `produtos`, `catalogo`, `delivery`, `pedido` ou `.pdf`: até 3 páginas e 1 PDF | Não |
| 4 | Pares de nome e preço no HTML (`R$ 32,90` perto de um título) | Não |
| 5 | PDF com texto: até 5 MB e 8 páginas, com `pypdf` (biblioteca gratuita) | Não |
| 6 | Página pública de plataforma de cardápio, conforme 4.3 | Não |
| 7 | Busca Tavily, dividida com a reputação | Não |
| 8 | Resumo por IA, só se houver texto e faltar estrutura | Sim |

PDF que é só imagem fica como "cardápio em imagem", com o link. Não haverá leitura de imagem nesta fase.

### 4.2 Resultado

```json
{
  "v": 2,
  "cardapio": { "tem": true, "url": "https://exemplo.com.br/cardapio", "tipo": "html", "qtd": 42,
                "itens": [{ "n": "Pizza margherita", "p": 49.9, "s": "Pizzas" }] },
  "preco": { "min": 18, "mediana": 46, "max": 89, "faixa": "$$" },
  "resumo": "Pizzaria com 42 itens e opções sem glúten",
  "diferenciais": ["delivery", "opção sem glúten"],
  "origem": { "cardapio": "jsonld", "resumo": "gemini" }
}
```

- **`cardapio.tem` só é verdadeiro com 3 itens ou mais, ou com um link conferido** que contenha preços ou itens. A palavra "menu" deixa de valer (P5). Registros antigos com `"mencionado"`, `"sim"` ou texto de dicionário são rebaixados na primeira execução.
- A faixa de preço exige ao menos 5 preços. Cifrões comparam com a mediana do mesmo subtipo.
- Até 60 itens no admin e 15 no registro vendido, para não aumentar os blocos cifrados.
- As chaves que a entrega já lê (`cozinha`, `cardapio`, `preco`, `produtos`) continuam preenchidas como texto curto.

### 4.3 O que pode e o que não pode ser acessado

Situação em 31/12/2026. Fica em `data/ref/politica_fontes.json`, e **fonte sem registro é tratada como proibida**.

| Fonte | O que foi verificado | Decisão |
| --- | --- | --- |
| Site da própria empresa | `robots.txt` lido a cada site | **Permitido**, respeitando o `robots.txt` |
| Instagram | `robots.txt` bloqueia tudo e exige permissão escrita para coleta automática | **Só o link** que está no site da empresa. Não abrir o perfil |
| Linktree | `robots.txt` bloqueia robôs não listados; os termos proíbem scraping de perfis | **Só o link** |
| Beacons, Bio.site | Termos não localizados | **Só o link** até alguém ler os termos |
| Anota AI | O domínio principal libera robôs, mas os termos (13.3, "d") vedam ao contratante copiar conteúdo da plataforma | **Só o link** |
| Goomer | O domínio principal libera robôs; termos lidos em parte, sem cláusula de coleta encontrada | **Só o link** até a leitura completa |
| Cardápio Web, MenuDino | Os domínios principais liberam robôs; termos do serviço não confirmados | **Só o link** até confirmar |
| iFood | Termos não lidos (página recusou acesso) | **Não acessar** |
| Google Maps | Termos proíbem extração e armazenamento | **Não acessar** |

Isso reduz o que foi pedido: a bio do Instagram e o Linktree **não** serão lidos. O link ainda tem valor, porque mostra que o cardápio existe e leva o comprador até ele. O passo 6 fica pronto no código e só liga quando a política de uma fonte mudar para "permitido".

As chaves `SCRAPE_GOOGLE_MAPS` e `SCRAPE_INSTAGRAM` continuam existindo e desligadas. Recomendo não ligar.

### 4.4 Cuidados ao abrir sites

- `robots.txt` por domínio, com cache por execução; pausa entre páginas do mesmo domínio.
- Conexão em 5 s, leitura em 10 s, 2 MB por página, 5 redirecionamentos.
- Recusar endereço que resolva para rede interna, inclusive depois de redirecionar.
- Antes de gravar ou mandar para a IA, remover CPF, e-mail, telefone e nomes em `Person`, `author`, `founder` e `employee`. A página de preços do Gemini informa que o conteúdo do plano grátis é usado para melhorar os produtos.
- O texto do site é dado, não instrução. A resposta da IA passa por um formato fixo, e item que não aparece no texto original é descartado.

### 4.5 IA que não derruba o job

Novo módulo `src/geomarket/enriquecimento/ia.py`. Toda chamada passa por ele, e ele **nunca lança erro**:

```python
ResultadoIA(estado="ok" | "pulada" | "falhou", dados={}, provedor="", motivo="")
```

| Mecanismo | Regra |
| --- | --- |
| Tempo por chamada | Conexão 5 s, leitura 20 s (hoje 90 s) |
| Tentativas | 1 modelo por provedor e por empresa. Gemini falhou, tenta Groq uma vez. Falhou, segue |
| Disjuntor por provedor | Abre com 3 falhas seguidas (tempo, 429, 5xx). Testa de novo após 120 s. Na segunda abertura, fica fechado até o fim |
| 429 | Obedece `retry-after`. Se a espera passar de 30 s, desiste do provedor na execução |
| 401, 403 ou modelo inexistente | Desliga o provedor ou descarta o modelo, sem insistir |
| Orçamento por job | 6 minutos, 12 chamadas Gemini e 8 Groq, ajustável por variável |
| Orçamento da execução | Dividido entre as UFs antes de começar |
| Acabou | Marca `ia_pendente` e a próxima execução retoma |

O pior caso da IA cai de cerca de 172 para 6 minutos por job. A página atual do Groq mostra 100 chamadas por dia nos modelos de texto, sem deixar claro de qual plano. Com 12 jobs por dia, 8 por job ficam dentro disso. O Gemini não publica o número do plano grátis fora do painel da conta, então o orçamento começa baixo.

**Contrato:** cada frente roda isolada. O job só falha se não conseguir ler a base ou gravar o resultado. Problema de IA, site ou busca aparece no admin como aviso.

Casos de teste: tempo esgotado, 429 com e sem `retry-after`, 503 seguido, JSON inválido, resposta vazia, chave ausente, orçamento zerado e os dois provedores fora. Em todos, A e B precisam estar salvos e o processo terminar com código 0.

### 4.6 Fila e execução

- **Estado por empresa e frente** em `estado.parquet.aes`: situação, data, tentativas e motivo. Guarda também o que **não** foi achado, para não repetir à toa.
- **Ordem:** nunca processadas primeiro, depois as mais antigas, usando `prioridade()`, que já existe e não é chamada. Revisita em 60 dias; falha temporária em 3; site inexistente em 120.
- **Grupos:** rodízio entre todos os grupos da taxonomia, com metade da cota para alimentação.
- **Tavily:** 28 buscas por dia, dentro de 900 por mês, e cache do autoteste por dia. Uma busca serve para reputação e cardápio.
- **Um só gravador:** cada UF gera uma parte cifrada; um job final `juntar`, com `if: always()`, mescla as partes, soma o uso da Tavily e publica. A trava de concorrência passa a ser única para execução agendada e manual.
- **Cópia de segurança:** antes de substituir, o arquivo atual vira `atual-anterior.parquet.aes`.
- **Carga mensal:** passa a baixar e decifrar `atual.parquet.aes` (P2). Se a release existir e a leitura falhar, a carga **para**, em vez de seguir vazia.

## 5. D1: `geomarket-schema-5`

### 5.1 Migração em vez de reset (P1, primeiro item da Fase 2)

- Novo diretório `apps/api/sql/migracoes/`, com `0005_enriquecimento.sql`. O arquivo entra no pacote de deploy.
- `deploy.mjs` passa a agir assim:

| Banco | Ação |
| --- | --- |
| Vazio | Cria com `schema.sql` |
| Versão 4 | Aplica `0005` e grava a versão 5 |
| Versão 5 | Nada |
| Versão desconhecida ou coluna faltando | **Para e explica.** Não apaga nada |

- `RESET_D1=1` deixa de funcionar com `--remote`. `reset.sql` fica só para o ambiente local.
- `schema.test.mjs` hoje exige o comportamento antigo e será reescrito.
- Teste novo: cria o banco na versão 4 com conta, compra e saldo, aplica a migração **duas vezes** e confere que nada sumiu e que a estrutura é igual à de `schema.sql`.

### 5.2 Tabelas novas

Só tabelas novas, sem `ALTER`, o que torna a migração repetível.

```sql
-- Resultado do enriquecimento por empresa. Só pessoa jurídica: nunca MEI nem empresário individual.
CREATE TABLE IF NOT EXISTS enriquecimento (
  cnpj TEXT PRIMARY KEY,
  versao TEXT NOT NULL,              -- mês da base em que a linha vale
  linha INTEGER NOT NULL,            -- posição no arquivo da UF
  uf TEXT NOT NULL,
  municipio INTEGER NOT NULL,
  cnae TEXT NOT NULL,
  nome TEXT NOT NULL,                -- fantasia ou razão social, já sem CPF
  nome_busca TEXT NOT NULL,          -- normalizado, para busca por começo
  subtipo INTEGER NOT NULL DEFAULT 0,
  subtipo_conf INTEGER NOT NULL DEFAULT 0,
  subtipo_origem TEXT NOT NULL DEFAULT '',   -- nome, cnae, site, ia ou admin
  subtipo_versao INTEGER NOT NULL DEFAULT 0,
  site TEXT,
  cardapio_url TEXT,
  cardapio_itens INTEGER NOT NULL DEFAULT 0,
  preco_faixa INTEGER NOT NULL DEFAULT 0,    -- 0 a 4
  nota REAL,
  avaliacoes INTEGER,
  sancao INTEGER,                    -- NULL = não verificado
  divida INTEGER,
  frentes_ok INTEGER NOT NULL DEFAULT 0,     -- bits A=1 B=2 C=4 D=8
  atualizado_em INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS enriq_recentes ON enriquecimento (atualizado_em DESC, cnpj);
CREATE INDEX IF NOT EXISTS enriq_uf_subtipo ON enriquecimento (uf, subtipo, atualizado_em DESC);
CREATE INDEX IF NOT EXISTS enriq_nome ON enriquecimento (nome_busca);

-- Uma linha por frente: o que achou, de onde e quando.
CREATE TABLE IF NOT EXISTS enriquecimento_frente (
  cnpj TEXT NOT NULL,
  frente TEXT NOT NULL CHECK (frente IN ('A','B','C','D')),
  estado TEXT NOT NULL CHECK (estado IN ('achou','nao_achou','pendente','erro','bloqueada')),
  fonte TEXT NOT NULL DEFAULT '',
  fonte_url TEXT,
  dados_json TEXT,                   -- até 6 KB
  motivo TEXT NOT NULL DEFAULT '',
  em INTEGER NOT NULL,
  PRIMARY KEY (cnpj, frente)
) WITHOUT ROWID;

-- Subtipo corrigido pelo admin. Os robôs leem e a correção prevalece.
CREATE TABLE IF NOT EXISTS subtipo_correcao (
  cnpj TEXT PRIMARY KEY,
  subtipo INTEGER NOT NULL,
  por TEXT NOT NULL,
  em INTEGER NOT NULL
) WITHOUT ROWID;

-- Pedido do admin para refazer uma empresa.
CREATE TABLE IF NOT EXISTS enriquecimento_pedido (
  cnpj TEXT PRIMARY KEY,
  por TEXT NOT NULL,
  em INTEGER NOT NULL,
  atendido_em INTEGER
) WITHOUT ROWID;

-- Histórico de execuções dos robôs, com o uso de IA e de buscas.
CREATE TABLE IF NOT EXISTS robo_execucao (
  id TEXT NOT NULL,
  uf TEXT NOT NULL,
  inicio INTEGER NOT NULL,
  fim INTEGER,
  estado TEXT NOT NULL,
  resumo_json TEXT NOT NULL,
  PRIMARY KEY (id, uf)
) WITHOUT ROWID;

-- Situação que o comprador dá a cada empresa comprada. Etiqueta, não CNPJ.
CREATE TABLE IF NOT EXISTS acompanhamento (
  conta_id TEXT NOT NULL,
  etiqueta INTEGER NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('em_contato','cliente','sem_interesse','contato_errado')),
  em INTEGER NOT NULL,
  PRIMARY KEY (conta_id, etiqueta)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS auditoria_recentes ON admin_auditoria (em DESC);
```

Observações:

- Telefone e e-mail **não** vão para o D1. O detalhe no admin lê o registro cifrado pela posição (`versao` e `linha`).
- "Novo" é a ausência de linha em `acompanhamento`, o que economiza gravação. Não há campo de texto livre, para o cliente não guardar ali dado pessoal de terceiros.
- Pedido de remoção (`retirar`) também apaga a empresa de `enriquecimento`, `enriquecimento_frente`, `subtipo_correcao` e `enriquecimento_pedido`.

### 5.3 Custo no plano grátis

O D1 grátis dá 5 milhões de linhas lidas e 100 mil gravadas por dia, e 5 GB.

- Gravação: cerca de 8 linhas por empresa (4 da tabela e índices, 4 das frentes). Com 960 empresas por dia, perto de 8 mil, ou 8% da cota.
- Leitura: páginas de até 50, por índice e com cursor. Sem `COUNT(*)` da tabela inteira.
- Espaço: teto de 150 mil empresas. Acima disso saem as mais antigas; o arquivo cifrado continua sendo a fonte completa.
- Tudo passa por `BancoMedido` e conta nas cotas atuais.

## 6. API

### 6.1 Admin

Todas usam o `exigirAdmin` que já protege `/api/admin/*`.

| Rota | Faz | Por minuto |
| --- | --- | --- |
| `GET /api/admin/empresas` | Busca e filtros, até 50 por página, com cursor | 30 |
| `GET /api/admin/empresas/resumo` | Cobertura por frente, UF e subtipo; cache de 5 min | 10 |
| `GET /api/admin/empresas/exportar` | CSV do filtro, até 1.000 linhas | 3 |
| `GET /api/admin/empresas/:cnpj` | Tudo de uma empresa | 30 |
| `POST /api/admin/empresas/:cnpj/subtipo` | Corrige o subtipo | 20 |
| `POST /api/admin/empresas/:cnpj/reprocessar` | Põe na fila dos robôs | 10 |
| `POST /api/admin/subtipo/testar` | Classifica um nome digitado, sem gravar | 30 |
| `GET /api/admin/execucoes` | Histórico dos robôs | 10 |
| `GET /api/admin/auditoria` | Registros de auditoria | 10 |

Filtros de `/empresas`: `q` (CNPJ ou começo do nome), `uf`, `municipio`, `grupo`, `subtipo`, `conf_min`, `conf_max`, `frente` com `estado`, `site`, `cardapio`, `sancao`, `divida`, `nota_min`, `desde`, `ordem` e `cursor`.

O detalhe devolve identificação, subtipo com origem e confiança, e as quatro frentes, sempre com fonte, endereço, data, situação e motivo. "Não verificado" aparece como tal, e nunca como "sem sanção".

**Limite por rota (P10):** `TETOS` passa a aceitar padrão com `:cnpj`, com uma chave única por padrão. As rotas de admin somam um segundo limite por sessão, além do IP.

**Auditoria:** reaproveita `registrarAuditoria`. Ações `empresas.buscar`, `empresas.ver`, `empresas.exportar`, `empresas.subtipo`, `empresas.reprocessar` e `auditoria.ver`. Em `para` vão os filtros e a quantidade, ou o CNPJ consultado. Hoje a função ignora falhas de gravação. Nas rotas de empresa, **se a auditoria não gravar, a resposta é 503 e o dado não sai**. A mudança de cotas continua como está.

### 6.2 Robôs (exigem `ROBO_TOKEN`)

| Rota | Faz |
| --- | --- |
| `POST /api/robos/enriquecimento` | Até 50 empresas por lote, dentro dos 200 KB atuais |
| `POST /api/robos/execucao` | Início e fim de execução |
| `GET /api/robos/pendencias` | Correções de subtipo e pedidos de reprocessamento |

A rota de lote valida o CNPJ (inclusive alfanumérico), recusa pessoa natural, ignora quem pediu remoção, remove CPF de novo e só aceita endereços `http` e `https`. Dado mais antigo não substitui o mais novo. A gravação usa um comando por tabela com `json_each`, para gastar poucas consultas por requisição.

### 6.3 Comprador

A busca continua no navegador, sem rota nova para filtrar.

| Item | Mudança |
| --- | --- |
| Endereço da busca | `sub=pizzaria.hamburgueria`. Buscas salvas antigas continuam valendo |
| `GET /api/previa` | Devolve também o subtipo |
| `GET /v1/compras/:id/parte` | Colunas novas no Essencial: "Tipo de negócio" e "Confiança do tipo". No Vertical: "Link do cardápio", "Itens do cardápio" e "Faixa de preço" |
| `POST /v1/ia/categoria` e consultor | Reconhecem subtipo na frase |
| `GET` e `POST /v1/acompanhamento` | Situação dos leads, só da própria conta e só de empresa comprada |

**Preço:** o subtipo entra de graça no filtro e no Essencial, como o CNAE. A regra de cobrar só o nível que existe não muda.

## 7. Interface (Fase 3)

### 7.1 Direção

Ferramenta de trabalho: densa, clara e rápida. Mantém Figtree e o azul da marca. Sem biblioteca de componentes nova, para não pesar no celular nem mudar a política de segurança (CSP).

`estilo.css` tem 1.863 linhas em um arquivo. Será dividido em `estilo/tokens.css`, `base.css`, `componentes.css` e um arquivo por tela.

### 7.2 Sistema visual

| Item | Definição |
| --- | --- |
| Cores | Papéis (`--superficie`, `--superficie-2`, `--borda`, `--texto`, `--acao`) sobre as cores atuais. Tema claro nesta fase, com os papéis prontos para um escuro depois |
| Situação | Achou, não achou, pendente e erro, sempre com ícone **e** texto |
| Nota | Excelente 80+, Boa 60 a 79, Regular 40 a 59, Fraca abaixo de 40 |
| Texto | 12, 14, 16, 20, 24 e 32 px; campo nunca menor que 16 px, para o celular não dar zoom |
| Espaço | Múltiplos de 4 |
| Toque | 48 px no celular; 36 px nas tabelas do computador |
| Movimento | 150 a 200 ms, desligado com `prefers-reduced-motion` |

Componentes novos: `Etiqueta`, `FiltroAtivo`, `PainelInferior`, `CartaoEmpresa`, `Tabela` (vira cartões no celular), `Nota`, `SituacaoFrente`, `LinhaDoTempo`, `ListaVirtual`, `BarraDeAcao`, `Abas` e `Numero`.

### 7.3 Navegação

| | Celular | Computador (960 px ou mais) |
| --- | --- | --- |
| Principal | Barra inferior: Buscar, Listas, Carrinho, Compras, Mais | Barra lateral recolhível |
| Em "Mais" | Minha base, Consultor, Créditos, Conta, Ajuda | Todos visíveis |
| Voltar do Android | Fecha painel ou perfil antes de sair da tela | Igual |

Manifesto: `display: standalone` e ícones PNG de 192 e 512, para instalar no Android. Sem funcionamento offline nesta fase.

### 7.4 Telas

**Início.** O campo "o que você vende" e "onde" no centro, exemplo real com números, atalhos por tipo de negócio e a prova do diferencial: mapa e consumo.

**Buscar.** É a tela que mais muda.

```text
Celular (360 px)                    Computador
┌──────────────────────────┐        ┌─────────┬──────────────────┬──────────────┐
│ Pizzarias · Campinas   ✎ │        │ FILTROS │ 1.234 empresas   │              │
│ [Filtros 3][Celular ×]…  │        │ Tipo    │ [Celular ×] [..] │     MAPA     │
│ 1.234 empresas   Ordenar │        │ Contato │ ☐ Pizzaria  82   │              │
├──────────────────────────┤        │ Porte   │   Cambuí · 2019  │  ou PERFIL   │
│ ☐ Pizzaria       82 Exc. │        │ Idade   │ ☐ Pizzaria  79   │  ao escolher │
│   Cambuí · desde 2019    │        │ Sinais  │   Centro · 2015  │  uma empresa │
│   ☎ celular ✉ e-mail 🌐  │        │         │ ...              │              │
├──────────────────────────┤        ├─────────┴──────────────────┴──────────────┤
│ [Lista]  Mapa   Mercado  │        │ 25 escolhidas · 25 créditos  [Adicionar]  │
└──────────────────────────┘        └───────────────────────────────────────────┘
```

- **Lista completa**, desenhada aos poucos, com os dados anônimos já baixados: subtipo, bairro, ano, contatos e nota. O nome parcial continua limitado a cinco exemplos por busca e à abertura do perfil, para não permitir copiar a base. O teto atual de 12 MB por busca (`MAX_DOWNLOAD`) continua: acima dele, a tela pede para reduzir a área.
- Atalhos no topo: "Com celular", "Com cardápio", "Abriu este mês", "Sem dívida encontrada", "Sem contato de contador". O texto é "encontrada" porque o arquivo público não separa "não tem" de "não verificado".
- Filtro de tipo de negócio agrupado, com contagem e aviso de quantas empresas não têm tipo identificado.
- Seleção de uma a uma, "as 50 melhores" ou todas.
- No computador, passar o mouse na lista destaca o ponto no mapa.

**Mapa.** Mantém camadas, raio, desenho e setores. A legenda recolhe no celular e o toque em um ponto abre o perfil em painel.

**Perfil da empresa** (`/empresa/:uf/:linha`).

| Bloco | Antes da compra | Depois |
| --- | --- | --- |
| Topo | Nome parcial, subtipo, bairro, nota | Nome completo e CNPJ |
| Por que esta nota | Fatores e pontos | Igual |
| Contato | Quais existem e aviso de contador | Telefone, e-mail, WhatsApp, com copiar e ligar |
| O que vende | "Tem cardápio" e o nível que inclui | Itens, preços, link |
| Reputação e regularidade | Existe ou não existe | Nota, fonte e data |
| Local e mercado | Bairro, renda e concorrentes | Endereço e mapa |

O conteúdo bloqueado é **descrito, nunca borrado**, e não vai para o navegador. Para empresário individual, só atividade, bairro ou setor e o aviso "sem contato, por lei e por regra nossa".

**Listas.** Junta buscas salvas e compras em duas abas. Dentro da compra: situação de cada lead, filtro por situação, barra de progresso e ação em massa.

**Exportação.** Uma folha com o formato (Excel ou CSV), as colunas, o filtro por situação e a contagem de linhas.

**Carrinho e créditos.** Por nível: quantas empresas têm o dado, quantas não têm e o total. Texto fixo: "Você só paga pelo que existe". Pix segue simulado e identificado.

**Minha base.** Mantém o fluxo e destaca "só enriquecer meus clientes" como opção própria.

### 7.5 Admin

Abas: Negócio, Base, **Empresas**, Robôs, Saúde e **Auditoria**.

- **Empresas:** cobertura no topo, busca por CNPJ ou nome, filtros da seção 6.1 e quatro marcas A, B, C e D por linha. Tabela no computador, cartões no celular.
- **Detalhe:** linha do tempo das frentes com fonte, data, motivo e dados; cardápio em tabela; subtipo com "por que" (termos encontrados), correção e reprocessamento.
- **Fila de revisão:** filtro pronto "confiança abaixo de 60", para corrigir em sequência.
- **Robôs:** execuções com uso de IA, buscas, disjuntor aberto e pendências.
- **Correção de texto:** o estado `quebrada` ganha nome, e os textos deixam de citar porcentagem fixa.

### 7.6 Critérios de aceite

- 360 × 800 sem rolagem lateral em nenhuma tela; conferido também em 412, 768, 1280 e 1536 px.
- Nenhuma falha séria no `axe`; tudo alcançável pelo teclado; contraste AA.
- Lista de 10 mil empresas rolando sem travar.
- JavaScript inicial não maior que o atual. O tamanho de hoje é medido no começo da Fase 3.
- Todo texto em português do Brasil.

## 8. Testes

| Área | O que entra |
| --- | --- |
| Classificador | Vetores nos dois motores, normalização, CPF, empate, pessoa natural, limites da IA |
| Pacote | Leitura com 16 e 17 bytes, ordem das linhas preservada, arquivo público sem dado identificável |
| Cardápio | JSON-LD simples, `@graph`, `hasMenu` como texto, endereço e objeto, preços em HTML, PDF, "menu" de navegação, sites hostis |
| IA | Os oito casos da seção 4.5 |
| Execução | Duas UFs em paralelo sem perda, contador da Tavily somado, amostra que avança |
| Migração | 4 para 5 com dados, duas vezes, e recusa de reset remoto |
| API admin | Sem sessão 401 em **cada** rota, sessão de comprador recusada, limite por minuto com CNPJs diferentes, auditoria gravada, auditoria fora do ar devolve 503, remoção some da busca, pessoa natural recusada |
| Comprador | Filtro por subtipo, endereço antigo, coluna nova só no nível certo, acompanhamento só da própria conta |

Os 58 testes da API continuam sem alteração. Se algum precisar mudar, isso será avisado antes.

## 9. Ordem de entrega

Um commit por item, com os testes passando em cada um.

**Fase 2**

1. Migração sem reset e schema 5.
2. Correções P2, P3, P4, P7 e P9 e o teste que já falhava.
3. Módulo de IA resiliente (P6).
4. Classificador: dicionário, dois motores e vetores.
5. Extração de cardápio e política de fontes (P5, P8, P12) e divisão da Tavily (P11).
6. Subtipo no pacote e na entrega; fixtures novas.
7. Rotas dos robôs e do admin, limites (P10) e auditoria.

**Fase 3**

1. Tokens, componentes e navegação.
2. Buscar, com filtros e lista completa.
3. Perfil e nota explicada.
4. Listas, acompanhamento, exportação e carrinho.
5. Admin: Empresas, detalhe, Auditoria.
6. Início, demais páginas, manifesto e conferência final em celular.

## 10. Riscos e o que depende do dono

| Risco | Como tratar |
| --- | --- |
| Usar o `deploy.mjs` antigo com o schema 5 | O item 1 da Fase 2 vem antes de tudo. **Não faça deploy de um pacote intermediário** |
| Subtipo errado em nome criativo | Confiança, corte em 60, correção no admin |
| Site com texto malicioso para a IA | Formato fixo e conferência com o texto original |
| Limite grátis mudar | Orçamentos por variável; o módulo degrada sozinho |
| Limite de 20 mil arquivos no Worker | Hoje são 16.468 segundo o relatório de produção. O plano soma 1 |

Depende do dono, depois das fases:

1. **Gerar o pacote de dados outra vez** na máquina que tem a base. Sem isso, o filtro de subtipo funciona nos testes, mas aparece vazio em produção.
2. **Fazer o deploy.** O `deploy.yml` que a carga mensal tenta chamar não existe no repositório, então a base nova não entra no ar sozinha.
3. **Conferir 300 classificações** para medir o acerto real.

Decisões tomadas no plano que podem ser revistas:

- Subtipo gratuito no Essencial.
- Instagram, Linktree e plataformas de cardápio só como link.
- Metade da cota dos robôs para alimentação.
- Sem tema escuro e sem modo offline nesta fase.

## 11. Regras que valem em todos os commits

Sem serviço pago, conta ou chave nova. Sem deploy e sem push. MEI só em contagem. Empresário individual sem telefone, e-mail, nome ou número. Sem sócio pessoa física e sem CPF. Login, limites, cotas, corte da conta e Pix simulado intactos. D1 só com acréscimos.

## 12. Fontes técnicas

- [Limites do Gemini](https://ai.google.dev/gemini-api/docs/rate-limits) e [preços e uso de dados](https://ai.google.dev/gemini-api/docs/pricing)
- [Limites do Groq](https://console.groq.com/docs/rate-limits)
- [Créditos da Tavily](https://docs.tavily.com/documentation/api-credits)
- [Preços e limites do D1](https://developers.cloudflare.com/d1/platform/pricing/)
- [schema.org Menu](https://schema.org/Menu), [MenuItem](https://schema.org/MenuItem) e [LocalBusiness no Google](https://developers.google.com/search/docs/appearance/structured-data/local-business)
- [robots.txt do Instagram](https://www.instagram.com/robots.txt), [robots.txt](https://linktr.ee/robots.txt) e [termos](https://linktr.ee/s/terms) do Linktree
- [Termos da Anota AI](https://assets.anota.ai/Termos_de_Uso.pdf), [Goomer](https://goomer.com.br/privacidade-e-termos-de-uso) e [Google Maps Platform](https://cloud.google.com/maps-platform/terms)
