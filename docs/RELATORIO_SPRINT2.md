# Relatório Sprint 2 — Pipeline SP e artefatos públicos

**Data**: 2026-12-30  
**Status**: entregue com medição em fixtures

## O que foi feito

- Publicador de artefatos versionados (`vitrine`, `blobs` cifrados AES-GCM+HKDF, `cubo`, `mercado/cubo_estab` com MEI separado, `seo/*.html`, `current.json`, `manifest.json`)
- Portas **MEI zero** e **Pessoa natural** bloqueiam a publicação
- Natureza EI aceita `2135` e `213-5`; regra temporal do Simples alinhada à do MEI
- Workflow mensal GitHub Actions (cron + `workflow_dispatch`) → download → processa → apaga ZIPs → R2
- Upload R2 via API S3 (`scripts/upload_r2.py`); sem secrets, encerra com mensagem clara
- Fixtures compactas layout RFB em `fixtures/receita/2026-11/` (inclui MEI `03621162` com exclusão futura)
- Oracle Free Tier removida do desenho operacional; motor reserva = contêiner multi-arch / PC do dono

## Critérios de aceite (medidos)

| Critério | Resultado MEDIDO |
| --- | --- |
| Publicação local SP nas fixtures | **13** leads na vitrine; **2** MEI só no cubo de mercado; **3** pessoa_natural |
| Porta MEI zero | **verde** (MEI fora da vitrine/blobs) |
| Porta Pessoa natural | **verde** (EI sem telefone/e-mail/número) |
| Tamanho máximo de arquivo público | **7407 bytes** (0,007 MB) — abaixo de 256 MB |
| Tempo da publicação nas fixtures | **0,126 s** |
| Parser RFB sem extensão `.csv` | Corrigido (EMPRECSV / ESTABELE / SIMPLES.*) |
| Upload R2 sem secrets | Exit 2 com mensagem listando secrets faltantes (dry path) |

## Pendente

- Carga completa SP na Actions (depende de secrets R2 + janela de disco do runner)
- Rollback blue/green com arquivo corrompido (script de fumaça 20 CNPJs ainda não automatizado)
- CNEFE/geocoding real (fixtures usam lat/lon sintéticos)
- Amostras SP originais (20k) não estavam no workspace; fixtures pequenas as substituem localmente

## Como reproduzir

```bash
PYTHONPATH=. python3 scripts/gerar_fixtures_sp.py
PYTHONPATH=. python3 scripts/publish_public_from_duckdb.py \
  --month 2026-11 --raw-dir ./fixtures/receita --processed-dir ./data/public --uf SP
python3 scripts/upload_r2.py --dir ./data/public   # exige secrets R2
```
