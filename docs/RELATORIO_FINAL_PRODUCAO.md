# Relatório final — lista de tarefas para produção

Status por item da lista validada em 30/12/2026.  
**feito** = entregue e exercitado nesta VM / no código.  
**parcial** = código ou fluxo existe, falta credencial do dono ou passada completa.  
**falta** = não feito (incluindo itens marcados “depois”).  
**dono** = só o dono pode concluir (conta GitHub/Cloudflare/Pix/domínio).

Smoke local (ensaio): **12/12 OK** em `http://127.0.0.1:8791` com a base Brasil (2026-11).  
Pacote: `/tmp/geomarket-deploy.tar.gz` (~1,4 GB) e pasta `/tmp/geomarket-deploy/`.

---

## 1. Dados da Receita (Brasil inteiro)

| Item | Status | Nota |
|------|--------|------|
| 1.1 ZIPs nov/2026 | feito | Download retomável; dados na VM `~/geomarket-dados` |
| 1.2 Processar Brasil (EI sem contato, sem MEI vendável, etc.) | feito | Pipeline `src/geomarket` |
| 1.3 Base por UF/município compacta | feito | Pacote `pacotes/2026-11` (~1,4 GB, ~7,9k arquivos) |
| 1.4 Atualização mensal | feito | `.github/workflows/monthly-etl.yml` |

## 2. IBGE (consumo e share)

| Item | Status | Nota |
|------|--------|------|
| 2.1–2.12 POF, Censo, CNEFE, malha, CEMPRE, share ≥5k | feito | `docs/FASE-1-DADOS.md` |
| 2.13 consumo aparente / demanda institucional | falta | Marcado “depois” |
| 2.14 Vigiar FTP aquisição alimentar | parcial | Workflow mensal; alerta dedicado opcional |

## 3. Mapa (Leaflet)

| Item | Status | Nota |
|------|--------|------|
| 3.1–3.13 Leaflet, PMTiles, filtros, seleção, carrinho, 4G | feito | Pintura de áreas corrigida; e2e 28/28 |
| 3.14 Valhalla | falta | Marcado “depois” |

## 4. Portal do cliente

| Item | Status | Nota |
|------|--------|------|
| 4.1–4.2 UI mobile-first + home | feito | Redesign mantido |
| 4.3 Login código e-mail + boas-vindas | parcial | Fluxo pronto; e-mail real precisa `EMAIL_*` (senão código pessoal / bootstrap) |
| 4.4–4.9 Busca, níveis, Pix simulado, CSV/XLSX, minha base | feito | Compra por linhas do pacote BR |
| 4.10 Só enriquecimento da base | parcial | Cotação/níveis existem; produto “só upgrade” no fluxo de upload |
| 4.11 Relatório PDF | feito | `apps/web/src/lib/relatorio.ts` |
| 4.12 Consultor IA | feito | Limite diário + fallback fatos |
| 4.13 Listas + alerta mês | feito | API listas; alerta no modelo |
| 4.14 SEO cidade×segmento BR | feito | Milhares de páginas estáticas |
| 4.15–4.16 Opt-out, termos, FAQ | feito | |

## 5. Enriquecimento

| Item | Status | Nota |
|------|--------|------|
| A lote (sanção/dívida + pipeline A1–A9 no pacote) | feito | Passada SP: 3/5000 com sanção |
| B sites | feito | 7/15 sites na amostra SP (~9/min) |
| C IA | parcial | Código pronto; **desligado** sem `GEMINI_API_KEY`/`GROQ_API_KEY` |
| D reputação | parcial | Código + guards; **desligado** sem `SCRAPE_*=true` |
| E orquestração + progresso admin | feito | Opt-out filtrado; workflow `enriquecimento.yml` |

## 6. Admin

| Item | Status | Nota |
|------|--------|------|
| 6.1 Painel | feito | |
| 6.2 Código por e-mail real | parcial | Precisa provedor `EMAIL_*` |
| 6.3–6.10 Progresso, cobertura, cotas, fontes, negócio, opt-out, botões, resumo | feito | Resumo também via Actions `monitor.yml` |

## 7. Produção

| Item | Status | Nota |
|------|--------|------|
| 7.1 Espelhar no GitHub | dono | `./scripts/github-setup.sh criar\|espelhar` |
| 7.2 Repo público + privado dados | dono | Script + `docs/PRODUCAO.md` |
| 7.3 Worker lê repo privado | feito | `fonteGithub` + chave AES |
| 7.4 Staging + produção | feito | `wrangler.staging.toml` / `GEOMARKET_STAGING=1` |
| 7.5 Deploy com checagem de prefixo | feito | `deploy.sh` fail-closed |
| 7.6 Backup D1 | feito | `backup-d1.yml` |
| 7.7 Monitoramento | feito | `monitor.yml` |
| 7.8 Segurança (rate limit, Turnstile, privado 404) | feito | Turnstile opcional |
| 7.9 Termos/privacidade/opt-out | feito | |
| 7.10 Pix real | dono | |
| 7.11 Domínio | dono | |
| 7.12 e2e BR | feito | 28/28 + smoke 12/12 |
| 7.13 Lançamento | dono | Após `apply` na conta Cloudflare |

---

## Comandos exatos (credenciais suas)

```bash
# Repos (na sua máquina, com gh)
gh auth login
./scripts/github-setup.sh criar
export GITHUB_DATA_TOKEN='…'   # PAT contents:read/write no repo privado
export GEOMARKET_REPO_DADOS=infotechbusinessia-art/geomarket-dados
./scripts/github-setup.sh publicar-dados 2026-11

# Pacote (já gerado nesta VM)
# /tmp/geomarket-deploy.tar.gz  →  extrair em qualquer Linux x64
tar -xzf geomarket-deploy.tar.gz && cd geomarket-deploy

# Deploy produção
CLOUDFLARE_API_TOKEN='…' \
GEOMARKET_DATA_KEY="$(cat ~/geomarket-dados/chave-dos-dados.txt)" \
  ./deploy.sh plan
CLOUDFLARE_API_TOKEN='…' \
GEOMARKET_DATA_KEY="$(cat ~/geomarket-dados/chave-dos-dados.txt)" \
  ./deploy.sh apply
./deploy.sh smoke https://geomarket-api.<subdomínio>.workers.dev

# Staging
GEOMARKET_STAGING=1 CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY='…' ./deploy.sh apply
```

### Secrets / vars a configurar

| Onde | Nome | Uso |
|------|------|-----|
| Worker | `GEOMARKET_DATA_KEY` | 64 hex — abre contatos |
| Worker | `MOCK_WEBHOOK_SECRET` | Pix simulado (o apply gera) |
| Worker | `ADMIN_BOOTSTRAP_CODE` | 1º login admin (o apply mostra) |
| Worker (opc.) | `GITHUB_DATA_TOKEN` | Release privada |
| Worker var (opc.) | `GITHUB_DATA_REPO` | `dono/geomarket-dados` |
| Actions | `CLOUDFLARE_API_TOKEN` | Backup D1 |
| Actions | `ROBO_TOKEN` + var `GEOMARKET_API_URL` | Monitor / progresso |
| Actions (opc.) | `GEMINI_API_KEY`, `GROQ_API_KEY`, `SCRAPE_*` | Frentes C/D |
| Worker (opc.) | `EMAIL_*`, `TURNSTILE_*` | Login e-mail e anti-bot |

---

## O que NÃO refizemos nesta continuação

Fases 1–3 já estavam no git e os dados do Brasil **ainda estavam** em `~/geomarket-dados` (sem regeneração). Continuamos da fase 4.
