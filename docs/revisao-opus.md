# Revisão Completa — Geo Market (Claude Opus, esforço alto)

Data: 31/12/2026 · Branch: `claude-opus-revisao` (worktree `/workspace/geomarket-cc`) · Base: `14e7f27`

> **Nota sobre limite do plano Pro:** o Claude Code executou integralmente a Fase 1 (benchmark e plano), a Fase 2 (migração D1, enriquecimento Python, IA resiliente, classificador de 136 subtipos, pacote/entrega e API de admin/robôs) e quase toda a Fase 3 (tokens, busca, perfil, listas/exportação/carrinho e os 5 módulos do painel Admin). Ao concluir a escrita do painel Admin, atingiu o limite de 5 horas do plano Pro (`You've hit your 5-hour limit · resets 12:30am (America/Sao_Paulo)`). A validação final, o ajuste defensivo de 1 linha em `c_ia.py` (`hasattr(ia, "disjuntor")`), os testes completos, o build, as capturas de tela e este documento foram finalizados na revisão pós-execução.

---

## 1. O que mudou

### 1.1 Interface do Comprador (`apps/web`)
- **Sistema visual moderno e responsivo (Android-first):** novos tokens CSS (`apps/web/src/estilo/`), barra lateral fixa no desktop, barra inferior no celular (390×844 sem rolagem lateral) e carregamento sob demanda por página (`apps/web/src/paginas.ts`).
- **Busca e explorador de leads (`/buscar`):**
  - Barra lateral de filtros com **11 grupos de tipo de negócio (136 subtipos)** + busca instantânea por subtipo e pills rápidos (*Com celular*, *Com site*, *Com cardápio*, *Abriu este mês*, *Sem dívida ou sanção encontrada*, *Sem contato de contador*).
  - Lista virtualizada (`ListaVirtual.tsx`) com cartões modernos (`CartaoEmpresa.tsx`), badges de disponibilidade (telefone, e-mail, site, cardápio, reputação) e pontuação de 0 a 100.
  - Mapa sincronizado com setores censitários e coroplético de renda/mercado.
- **Perfil da empresa (`Perfil.tsx`, `Empresa.tsx`):**
  - Gaveta/página com **pontuação explicada** em 7 critérios transparentes, painel *O que já foi verificado* (frentes A, B, C, D) e descrição clara do que vem em cada nível de compra (conteúdo pago descrito, nunca borrado e nunca vazado ao navegador).
- **Listas, acompanhamento, exportação e carrinho:**
  - Buscas salvas e compras organizadas em abas (`AbasDeListas.tsx`), status de cada lead comprado (`SituacaoDoLead.tsx`, `acompanhamento.ts`), exportação configurável com escolha de colunas (`Exportar.tsx`) e carrinho transparente por nível mantendo o Pix claramente simulado.

### 1.2 Painel Admin Completo (`/admin`, `apps/web/src/paginas/admin/`)
- **6 abas:** *Negócio*, *Base*, **Empresas**, *Robôs*, *Saúde* e **Auditoria**.
- **Aba Empresas (`Empresas.tsx`):** cobertura no topo (empresas enriquecidas, com site, com cardápio/produtos, com nota de clientes), barras de progresso das frentes A/B/C/D, botão **Fila de revisão** (confiança < 60), busca por CNPJ ou nome, filtros por UF, subtipo, frente e regularidade, e exportação CSV.
- **Detalhe da Empresa (`Detalhe.tsx`):** navegação sequencial (*Anterior / Próxima*), explicação da classificação de subtipo (*Por que* + candidatos), correção manual de subtipo com salvamento em `subtipo_correcao`, botão de reprocessamento (`enriquecimento_pedido`), linha do tempo completa das frentes A, B, C e D com fontes, datas, motivos, links públicos (site, Instagram, link-in-bio, delivery) e tabela de itens de cardápio/produtos.
- **Abas Robôs (`Execucoes.tsx`) e Auditoria (`Auditoria.tsx`):** histórico de execuções com uso de IA, buscas Tavily e estado do disjuntor; visualização paginada da tabela `admin_auditoria`.

### 1.3 Enriquecimento Gratuito e IA Resiliente (`src/geomarket/enriquecimento/`)
- **Extração determinística de cardápio e produtos (`cardapio.py`, `pagina.py`, `pdf_texto.py`, `rede.py`):**
  - Parsing de JSON-LD `schema.org` (`Menu`, `MenuItem`, `Restaurant`, `FoodEstablishment`, `Product`, `LocalBusiness`, `Offer`, `@graph`), OpenGraph/meta tags, preços em HTML e extração de texto de PDFs de cardápio;
  - Eliminação do falso positivo da palavra "menu" de navegação;
  - Política de fontes (`data/ref/politica_fontes.json`): Instagram, Linktree e plataformas de delivery/cardápio entram apenas como referência de link, sem scraping que viole termos.
- **IA resiliente (`ia.py`, `c_ia.py`):** timeouts curtos, skip-and-continue, circuit breaker (disjuntor), orçamento por execução e fallback gratuito (Gemini → Groq → degradação determinística) para que nenhum job de UF falhe por 429/503/timeout.
- **Execução e fila dos robôs (`deposito.py`, `estado.py`, `cota_busca.py`, `envio.py`, `orquestra.py`):** partes isoladas por UF sem sobrescrita em paralelo, amostra que avança sem repetir sempre as mesmas 80 empresas, divisão da cota Tavily respeitando o teto de 900 buscas/mês e parada em 432/433, e envio de resultados + aplicação de correções do Admin.

### 1.4 Classificador de Subtipo Fino (`data/ref/subtipos.json`, `src/geomarket/subtipo.py`, `packages/core/src/subtipo.ts`)
- Dicionário único e versionado (`subtipos-1`) com **11 grupos e 136 subtipos**, espelhado em Python e TypeScript com vetores de teste compartilhados (`fixtures/subtipos/`).
- Normalização de acentos, remoção de sufixos societários (`LTDA`, `ME`, `EIRELI`, `EPP`, `SLU`, `S/A`), expansão de abreviações (`REST`, `LANCH`, `PAD`, `CHURR`, `SUPERM`, `FARM`, `DROG`, `ODONT`, `VET`, `MEC`...) e **remoção/sanitização de CPF embutido** (`sem_cpf`).
- Grupos cobertos (136 subtipos no total):
  1. **Alimentação fora do lar (29):** hamburgueria, pizzaria, churrascaria, self_service_quilo, japones_sushi, chinesa, arabe, italiana, mexicana, nordestina, mineira, frutos_do_mar, vegana_saudavel, lanchonete, pastelaria_salgados, espetinho, marmitaria, acai_sorveteria, cafeteria, padaria_confeitaria, doceria_chocolateria, bar_boteco, cervejaria_choperia, bar_com_musica, buffet_eventos, refeicao_coletiva, ambulante_food_truck, galeteria_frango, casa_de_sucos.
  2. **Mercados e alimentos (12):** supermercado, hipermercado_atacarejo, mercearia_minimercado, hortifruti, acougue, peixaria, laticinios_frios, produtos_naturais, emporio, adega_bebidas, conveniencia, tabacaria.
  3. **Farmácia e perfumaria (5):** farmacia_drogaria, farmacia_manipulacao, farmacia_homeopatica, perfumaria_cosmeticos, medicos_ortopedicos.
  4. **Beleza e bem-estar (8):** salao_beleza, barbearia, esmalteria, clinica_estetica, depilacao, sobrancelhas_cilios, spa_massagem, tatuagem_piercing.
  5. **Esporte e atividade física (8):** academia, crossfit_funcional, pilates, yoga, artes_marciais, natacao, danca, quadras_arena.
  6. **Animais (6):** pet_shop, banho_tosa, clinica_veterinaria, hospital_veterinario, hotel_creche_pet, agropecuaria_racoes.
  7. **Automotivo (12):** oficina_mecanica, auto_eletrica, funilaria_pintura, borracharia_pneus, alinhamento, lava_rapido, som_acessorios, tapecaria_automotiva, autopecas, desmanche_usadas, moto_oficina, moto_pecas.
  8. **Saúde (15):** odontologia, clinica_medica, oftalmologia, dermatologia, ortopedia, pediatria, cardiologia, vacinacao, laboratorio, diagnostico_imagem, fisioterapia, psicologia, nutricao, fonoaudiologia, enfermagem_home_care.
  9. **Moda (12):** moda_feminina, moda_masculina, moda_infantil, moda_intima, fitness_praia, uniformes, noivas_festa, brecho, calcados, bolsas_malas, joias, artigos_esportivos.
  10. **Construção (12):** material_construcao, tintas, material_eletrico, material_hidraulico, ferragens_ferramentas, madeireira, vidracaria, pisos_revestimentos, marmoraria, areia_pedra_tijolo, iluminacao, gesso_drywall.
  11. **Casa e serviços (17):** moveis, moveis_planejados, colchoes, eletrodomesticos, otica, papelaria, floricultura, celulares, escola_infantil, escola_idiomas, autoescola, escola_musica, preparatorio, hotel, pousada, motel, hostel.

---

## 2. Destaques do Benchmark (`docs/benchmark-concorrentes.md`)
- Analisados 7 referenciais: **Econodata, Speedio, CNPJ.biz, Casa dos Dados, Apollo, LinkedIn Sales Navigator e extratores Google Maps**.
- **Diferencial único do Geo Market:** mapa por setor censitário, estimativa de consumo via IBGE POF, market share e deduplicação automática da base própria do cliente — nenhum concorrente de CNPJ oferece isso junto.
- **Lacunas atacadas nesta revisão:** lista completa navegável de resultados, filtros persistentes com contagem, classificação fina além do CNAE (sem violar termos do Google Maps), perfil da empresa com pontuação explicada, status de acompanhamento por lead e exportação configurável.

---

## 3. Migrações D1, Novos Endpoints, Permissões e Exposição de Dados (Revisão pré-deploy)

### 3.1 Migração D1 aditiva (`geomarket-schema-4` → `geomarket-schema-5`)
- Arquivo: `apps/api/sql/migracoes/0005_enriquecimento.sql` (100% aditiva e idempotente; `deploy.mjs` agora recusa `RESET_D1=1` em banco remoto e valida que nenhuma migração apaga ou altera tabelas existentes).
- Novas tabelas e índices:
  - `enriquecimento` (somente PJ: nunca MEI nem empresário individual; não armazena telefone/e-mail) + índices `enriq_recentes`, `enriq_uf_subtipo`, `enriq_nome`;
  - `enriquecimento_frente` (resultado por frente A/B/C/D com fonte, URL, `dados_json`, motivo e timestamp);
  - `subtipo_correcao` (correções manuais do admin);
  - `enriquecimento_pedido` (fila de reprocessamento do admin);
  - `robo_execucao` + índice `execucao_recentes`;
  - `acompanhamento` (status de prospecção do comprador por `conta_id` e `etiqueta`, sem guardar CNPJ);
  - índice `auditoria_recentes` em `admin_auditoria (em DESC)`.

### 3.2 Novos Endpoints da API
- **Admin (exclusivos de admin, 401 sem sessão, 403 para comprador, rate-limited e com auditoria obrigatória em `admin_auditoria` — falhando fechado com 503 se a auditoria não gravar nas rotas de empresa):**
  - `GET /api/admin/empresas` — lista filtrável e paginada de empresas enriquecidas;
  - `GET /api/admin/empresas/resumo` — cobertura agregada por frente, UF e subtipo;
  - `GET /api/admin/empresas/exportar` — exportação CSV do recorte;
  - `GET /api/admin/empresas/:cnpj` — detalhe completo (frentes A/B/C/D, fontes, timestamps, cardápio/produtos, subtipo, links; bloqueia 404 se o registro for `pn`/natureza 2135);
  - `POST /api/admin/empresas/:cnpj/subtipo` — correção manual de subtipo;
  - `POST /api/admin/empresas/:cnpj/reprocessar` — enfileira reprocessamento;
  - `POST /api/admin/subtipo/testar` — testa classificação de subtipo;
  - `GET /api/admin/execucoes` — histórico de execuções dos robôs;
  - `GET /api/admin/auditoria` — consulta aos registros de `admin_auditoria`.
  - *(Nota: `GET /api/admin/painel`, `GET /api/admin/resumo`, `POST /api/admin/optout` e `GET /api/admin/exportar` também passaram a registrar auditoria; `GET /api/admin/cotas` permanece sem auditoria por compatibilidade com teste original.)*
- **Robôs (autenticados via `Bearer ROBO_TOKEN`):**
  - `POST /api/robos/enriquecimento` — recebe lote enriquecido (rejeita `pn` e `mei` na entrada);
  - `POST /api/robos/execucao` — registra telemetria da execução (IA, Tavily, disjuntor);
  - `GET /api/robos/pendencias` — lê correções de subtipo e pedidos de reprocessamento;
  - `POST /api/robos/atendido` — marca pedido de reprocessamento como atendido.
- **Comprador (autenticados pela sessão da conta):**
  - `GET /v1/acompanhamento` e `POST /v1/acompanhamento` — lê/atualiza status de prospecção apenas das etiquetas compradas pela própria conta;
  - `GET /v1/compras/empresa` — lê dados já comprados de uma empresa específica da conta;
  - Filtro de subtipo na busca do comprador (`?sub=<subtipo>`).

### 3.3 Permissões e Exposição de Dados
- **Permissão adicional no deploy:** o script `deploy.mjs` atualizado requer **Workers KV Storage: Edit** no token de deploy (além das permissões atuais) para atualizar a configuração/versão de forma segura sem reset.
- **Regras de dados preservadas e reforçadas:**
  - **MEI:** nunca vendável, rejeitado na ingestão de enriquecimento e nunca classificado para venda (apenas contagens agregadas);
  - **Empresário individual (natureza `2135` / `pn`):** nunca expõe telefone, e-mail, nome do dono ou número do endereço; rejeitado em `POST /api/robos/enriquecimento` e bloqueado com 404 em `GET /api/admin/empresas/:cnpj`;
  - **Sócio PF e CPF:** nenhum dado de sócio PF; CPF embutido em nomes removido por `sem_cpf()`;
  - **Assets públicos (`apps/web/dist/`):** zero tokens, chaves ou referências a `investx`.

---

## 4. Pendências e Próximos Passos
1. **Revisão e aprovação antes de deploy:** enviar a lista da seção 3 (schema 5 aditivo, novos endpoints, permissão KV Edit) ao revisor de Cloudflare antes de publicar no ambiente de validação.
2. **Regerar o pacote de dados (2026-11 ou mais recente)** para preencher o índice de subtipos na base real (sem isso, o filtro de subtipo funciona nos testes/fixtures, mas fica vazio em produção).
3. **Configurar `ROBO_TOKEN` e `GEOMARKET_API_URL`** alinhados entre Worker e GitHub Actions para que as próximas execuções dos robôs alimentem automaticamente a aba **Empresas** do Admin.
4. **Amostra de validação humana:** revisar ~300 classificações reais na *Fila de revisão* do Admin para calibrar pesos do dicionário `subtipos-1`.
5. **Acabamento opcional (após reset do limite do Claude Pro às 00:30 BRT):** revisão estética fina da Home (`Inicio.tsx`) e páginas secundárias (`Ajuda`, `Privacidade`, `Termos`) e execução da suíte e2e completa (`apps/web/e2e/telas.mjs`).
