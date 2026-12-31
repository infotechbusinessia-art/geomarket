# Progresso — lista de tarefas para produção

Atualizado continuamente. Status: **feito** / **parcial** / **falta**.

## Fase 1 — Dados Brasil

| Item | Status | Nota |
|------|--------|------|
| 1.1–1.4 Receita nov/2026, pipeline, pacotes, workflow mensal | feito | Pacote `~/geomarket-dados/pacotes/2026-11` (1.445 MB, 7.890 arquivos). Relatório: `docs/FASE-1-DADOS.md` |
| 2.1–2.12 IBGE/POF/Censo/CEMPRE/share | feito | Mesmo relatório |
| 2.13 consumo aparente / demanda institucional | falta | Marcado “depois” na lista |
| 2.14 vigiar FTP aquisição alimentar | parcial | Pendente na fase 3/4 |

## Fase 2 — Mapa + portal

| Item | Status | Nota |
|------|--------|------|
| Worker: prévia, compra, dedupe, listas, login, admin API | feito | Commit `b86ca35` |
| 3.1–3.13 Leaflet + PMTiles Brasil | feito | Pintura de áreas, bolhas, pontos; e2e 28/28 |
| 4.1–4.16 Portal mobile-first sobre dados BR | feito | SEO 8.547 páginas; relatório `docs/FASE-2-MAPA-PORTAL.md` |
| Relatório fase 2 + screenshots | feito | `/opt/cursor/artifacts/fase2-e2e/` |
| 3.14 Valhalla | falta | Marcado “depois” |

## Fase 3 — Enriquecimento

| Item | Status | Nota |
|------|--------|------|
| A–E + workflows + passada real limitada | feito | `docs/FASE-3-ENRIQUECIMENTO.md`; B 7/15 sites SP; C/D off sem chave |

## Fase 4 — Admin + produção

| Item | Status | Nota |
|------|--------|------|
| 6.x painel admin novo no front | parcial | `Admin.tsx` reescrito; falta validar no browser |
| 7.x staging, GitHub dados, backup, docs | falta | |

## Fase 5 — Pacote de deploy

| Item | Status | Nota |
|------|--------|------|
| plan/apply/smoke com dados BR | parcial | Pacote antigo existe; falta adaptar ao pacote embutido/GitHub |

## O que você precisa fazer (credenciais)

- `CLOUDFLARE_API_TOKEN` no `deploy.sh apply` (outra máquina)
- Conta GitHub `infotechbusinessia-art` + `GITHUB_DATA_TOKEN` para o repo privado de dados
- Chaves Gemini/Groq/Instagram (opcionais; frentes C/D ficam desligadas sem elas)
- Pix real (7.10) e domínio (7.11): só o dono
