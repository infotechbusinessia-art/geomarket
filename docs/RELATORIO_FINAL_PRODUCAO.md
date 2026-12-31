# Relatório final — lista de tarefas para produção

Status por item da lista validada em 30/12/2026.  
**feito** = entregue e exercitado nesta VM / no código.  
**parcial** = código ou fluxo existe, falta credencial do dono ou passada completa.  
**falta** = não feito (incluindo itens marcados “depois”).  
**dono** = só o dono pode concluir (conta GitHub/Cloudflare/Pix/domínio).

Smoke local (ensaio): **12/12 OK** em `http://127.0.0.1:8791` com a base Brasil (2026-11).  
Pacote em partes (40 MB): `/opt/cursor/artifacts/deploy-parts/` · tar SHA-256 em `SHA256SUMS`.  
> Desatualizado desde o schema 5: o `apply` não apaga mais o D1 remoto e `RESET_D1=1` é recusado nele. Ver `docs/PRODUCAO.md`.

Migração D1: `apply` detecta `sql/schema.versao` + colunas críticas; se divergir, `sql/reset.sql` + recreate (`RESET_D1=1` força).

---

## Totais medidos — pacote `2026-11` (`br.json`)

| UF | Empresas à venda (v) | MEI (só contagem) | População | Linhas no arquivo (n) |
|----|---------------------:|------------------:|----------:|----------------------:|
| AC | 32.794 | 23.278 | 887.785 | 32.778 |
| AL | 114.852 | 124.993 | 3.221.092 | 114.828 |
| AM | 156.855 | 139.878 | 4.360.896 | 156.808 |
| AP | 32.341 | 20.622 | 809.948 | 32.332 |
| BA | 638.854 | 654.076 | 14.889.318 | 638.618 |
| CE | 395.464 | 375.638 | 9.302.146 | 395.359 |
| DF | 273.500 | 218.057 | 3.009.996 | 273.388 |
| ES | 277.304 | 348.664 | 4.150.671 | 277.163 |
| GO | 520.185 | 552.856 | 7.494.967 | 519.883 |
| MA | 231.722 | 153.109 | 7.024.481 | 231.612 |
| MG | 1.417.683 | 1.556.766 | 21.460.053 | 1.417.226 |
| MS | 197.498 | 189.670 | 2.946.292 | 197.396 |
| MT | 303.498 | 278.573 | 3.944.294 | 303.401 |
| PA | 282.531 | 245.789 | 8.756.274 | 282.415 |
| PB | 175.544 | 182.021 | 4.182.765 | 175.505 |
| PE | 357.176 | 400.398 | 9.583.104 | 357.072 |
| PI | 139.815 | 103.083 | 3.392.558 | 139.708 |
| PR | 1.072.161 | 961.781 | 11.952.328 | 1.071.296 |
| RJ | 1.004.515 | 1.334.777 | 17.225.366 | 1.003.581 |
| RN | 155.683 | 159.412 | 3.463.678 | 155.634 |
| RO | 91.988 | 84.641 | 1.757.321 | 91.923 |
| RR | 26.787 | 24.951 | 761.005 | 26.775 |
| RS | 910.278 | 866.765 | 11.233.169 | 909.605 |
| SC | 801.920 | 768.298 | 8.312.660 | 801.611 |
| SE | 87.533 | 90.374 | 2.307.235 | 87.507 |
| SP | 4.847.772 | 3.984.379 | 46.178.778 | 4.845.143 |
| TO | 94.754 | 89.419 | 1.595.963 | 94.719 |
| **BR** | **14.641.007** | **13.932.268** | **214.204.143** | **14.633.286** |

Pacote em disco: ~1,4 GB · ~7.890 arquivos de dados · ~16.468 assets no dist do Worker.  
Maior asset: ~2,4 MiB (≪ 25 MiB). Script do Worker: ~169 KiB.

### Workers Free — viabilidade do deploy ~1,4 GB

| Limite Free | Pacote | OK? |
|-------------|--------|-----|
| ≤ 20.000 arquivos de asset | 16.468 | sim |
| ≤ 25 MiB por arquivo | máx. ~2,4 MiB | sim |
| Tamanho do script Worker | ~169 KiB | sim |
| Soma total dos assets | ~1,5 GB | **sem teto documentado** no Free atual (só contagem + por arquivo) |

**Conclusão:** o deploy embutido com `/privado` é **viável no Free** pelos limites oficiais. Upload demora; se falhar por timeout/rede, use `SEM_PRIVADO=1` + release GitHub cifrada (`GITHUB_DATA_REPO` + `GITHUB_DATA_TOKEN`).

---

## 1. Dados da Receita (Brasil inteiro)

| Item | Status | Nota |
|------|--------|------|
| 1.1 ZIPs nov/2026 | feito | Download retomável; dados na VM `~/geomarket-dados` |
| 1.2 Processar Brasil (EI sem contato, sem MEI vendável, etc.) | feito | Pipeline `src/geomarket` |
| 1.3 Base por UF/município compacta | feito | Pacote `pacotes/2026-11` |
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
| 4.3 Login código e-mail + boas-vindas | parcial | Fluxo pronto; e-mail real precisa `EMAIL_*` |
| 4.4–4.9 Busca, níveis, Pix simulado, CSV/XLSX, minha base | feito | Compra por linhas do pacote BR |
| 4.10 Só enriquecimento da base | parcial | Cotação/níveis existem; produto “só upgrade” no upload |
| 4.11 Relatório PDF | feito | `apps/web/src/lib/relatorio.ts` |
| 4.12 Consultor IA | feito | Limite diário + fallback fatos |
| 4.13 Listas + alerta mês | feito | API listas |
| 4.14 SEO cidade×segmento BR | feito | Milhares de páginas estáticas |
| 4.15–4.16 Opt-out, termos, FAQ | feito | |

## 5. Enriquecimento

| Item | Status | Nota |
|------|--------|------|
| A lote | feito | Passada SP: 3/5000 com sanção |
| B sites | feito | 7/15 sites na amostra SP (~9/min) |
| C IA | parcial | Código pronto; off sem `GEMINI_API_KEY`/`GROQ_API_KEY` |
| D reputação | parcial | Off sem `SCRAPE_*=true` |
| E orquestração + progresso admin | feito | Opt-out filtrado; `enriquecimento.yml` |

## 6. Admin

| Item | Status | Nota |
|------|--------|------|
| 6.1 Painel | feito | |
| 6.2 Código por e-mail real | parcial | Precisa `EMAIL_*` |
| 6.3–6.10 Progresso, cobertura, cotas, fontes, negócio, opt-out, botões, resumo | feito | `monitor.yml` |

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
| 7.8 Segurança | feito | Turnstile opcional; `/privado` 404 |
| 7.9 Termos/privacidade/opt-out | feito | |
| 7.10 Pix real | dono | |
| 7.11 Domínio | dono | |
| 7.12 e2e BR | feito | 28/28 + smoke 12/12 |
| 7.13 Lançamento | dono | Após `apply` |
| Migração D1 no apply | feito | Versão `geomarket-schema-3` + reset se divergir |

---

## Comandos — pacote em partes

```bash
# Baixar deploy-parts/, depois:
cat geomarket-deploy.tar.gz.part* > geomarket-deploy.tar.gz
sha256sum -c SHA256SUMS --ignore-missing
tar -xzf geomarket-deploy.tar.gz && cd geomarket-deploy
CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY="$(cat ../chave-dos-dados.txt)" ./deploy.sh apply
# Se ainda houver D1 legado teimoso:
RESET_D1=1 CLOUDFLARE_API_TOKEN='…' GEOMARKET_DATA_KEY='…' ./deploy.sh apply
./deploy.sh smoke https://geomarket-api.<subdomínio>.workers.dev
```

## `scripts/github-setup.sh` — o que precisa

| Item | Valor |
|------|--------|
| Conta/org | `infotechbusinessia-art` (ou `GEOMARKET_GH_ORG`) |
| CLI | `gh` autenticado (`gh auth login` ou `GH_TOKEN` / `GITHUB_TOKEN`) |
| Permissões do token | `repo` (criar público+privado), `contents:write` no repo de dados para releases |
| Comandos | `criar` · `publicar-dados AAAA-MM` · `espelhar` |
| Vars após criar | `GEOMARKET_REPO_DADOS=infotechbusinessia-art/geomarket-dados` |
| Secret Actions | `DADOS_TOKEN` / `GITHUB_DATA_TOKEN`, `GEOMARKET_DATA_KEY`, `ROBO_TOKEN` |

---

## Secrets / vars Cloudflare

| Onde | Nome | Uso |
|------|------|-----|
| Worker | `GEOMARKET_DATA_KEY` | 64 hex — abre contatos |
| Worker | `MOCK_WEBHOOK_SECRET` | Pix simulado (o apply gera) |
| Worker | `ADMIN_BOOTSTRAP_CODE` | 1º login admin (o apply mostra) |
| Worker (opc.) | `GITHUB_DATA_TOKEN` | Release privada |
| Worker var (opc.) | `GITHUB_DATA_REPO` | `dono/geomarket-dados` |
| Actions | `CLOUDFLARE_API_TOKEN` | Backup D1 |
| Actions | `ROBO_TOKEN` + var `GEOMARKET_API_URL` | Monitor / progresso |
