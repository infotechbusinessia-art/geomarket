# Arquitetura — Info Tech BI Geo Market

## Visão

Portal de empresas (CNPJ) por setor e cidade. Primeira vertical: **food service em São Paulo**. Roda no plano
gratuito da Cloudflare; o tratamento dos dados é feito fora dela, em Python.

```text
Receita Federal
      │
      ▼
Pipeline Python + DuckDB ── GitHub Actions (rotina mensal, ainda não executada) ou máquina local
      │
      ├── contagens, bairros e mapa (públicos) ──► arquivos do site
      └── carga.sql (contatos, reservada) ───────► D1 geomarket-db
                                                        ▲
Navegador ── páginas e mapa ──► arquivos estáticos      │
          └─ /v1 e /api ──────► Worker geomarket-api ───┘──► Workers AI
```

## Decisões

- **Um Worker só.** Os arquivos são servidos sem acionar o Worker, então navegar, ver o mapa e abrir páginas de
  cidade não gasta cota. O Worker cuida de busca, créditos, compras, comparação de base, consultor e admin.
- **O contato só sai do banco depois da compra.** A busca devolve nome e CNPJ parciais e se existe telefone ou
  e-mail. Contato e CNPJ completo ficam em outra tabela, lida apenas para montar o arquivo de quem comprou.
- **Sem cadastro.** Cada navegador recebe um código aleatório em cookie, ligado ao saldo e às compras.
- **Páginas em HTML no build.** Uma por rota e uma por cidade com empresas. As de cidade não carregam
  JavaScript.
- **A IA só redige.** Os números da resposta são calculados da base; texto da IA com número que não está no
  cálculo é descartado.
- **Motor mensal no GitHub Actions**, com contêiner amd64/arm64 de reserva. Oracle ficou fora do plano por
  exigir CNPJ.

## Regras LGPD inegociáveis

1. MEI fora da base vendável (exclusão futura ainda é MEI ativo)
2. Empresário individual (`2135`): sem telefone, e-mail, nome do titular, número; geo só bairro/setor
3. Sem sócio PF; CPF embutido em nome removido
4. Portas **MEI zero** e **Pessoa natural** bloqueiam publicação
5. CNPJ alfanumérico (A–Z) com DV oficial
