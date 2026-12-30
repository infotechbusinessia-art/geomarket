/**
 * Banco em memória para testes locais e publish-app (sem D1).
 * Espelha o subconjunto usado pelas rotas da carteira/compras.
 */

export type Row = Record<string, unknown>;

export class MemoryDb {
  tables: Record<string, Row[]> = {
    conta: [],
    membro: [],
    credito_lote: [],
    ledger: [],
    pagamento: [],
    compra: [],
    optout: [],
    ia_uso: [],
    assinatura: [],
  };

  async exec(_sql: string): Promise<void> {
    // no-op for DDL in memory mode
  }

  prepare(sql: string) {
    const self = this;
    return {
      bind(...params: unknown[]) {
        return {
          async first<T = Row>(): Promise<T | null> {
            return self.queryOne(sql, params) as T | null;
          },
          async all<T = Row>(): Promise<{ results: T[] }> {
            return { results: self.queryAll(sql, params) as T[] };
          },
          async run(): Promise<{ success: boolean }> {
            self.run(sql, params);
            return { success: true };
          },
        };
      },
      async first<T = Row>(): Promise<T | null> {
        return self.queryOne(sql, []) as T | null;
      },
      async all<T = Row>(): Promise<{ results: T[] }> {
        return { results: self.queryAll(sql, []) as T[] };
      },
      async run(): Promise<{ success: boolean }> {
        self.run(sql, []);
        return { success: true };
      },
    };
  }

  private queryOne(sql: string, params: unknown[]): Row | null {
    const rows = this.queryAll(sql, params);
    return rows[0] ?? null;
  }

  private queryAll(sql: string, params: unknown[]): Row[] {
    const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

    if (normalized.startsWith("select sum(restante)")) {
      const contaId = params[0];
      const lotes = this.tables.credito_lote.filter(
        (l) => l.conta_id === contaId && Number(l.restante) > 0,
      );
      const saldo = lotes.reduce((a, l) => a + Number(l.restante), 0);
      return [{ saldo }];
    }

    if (normalized.includes("from credito_lote") && normalized.includes("order by expira_em")) {
      const contaId = params[0];
      return this.tables.credito_lote
        .filter((l) => l.conta_id === contaId && Number(l.restante) > 0)
        .sort((a, b) => Number(a.expira_em) - Number(b.expira_em));
    }

    if (normalized.includes("from credito_lote") && normalized.includes("where conta_id")) {
      const contaId = params[0];
      return this.tables.credito_lote.filter((l) => l.conta_id === contaId);
    }

    if (normalized.includes("from ledger") && normalized.includes("idem")) {
      return this.tables.ledger.filter(
        (l) => l.conta_id === params[0] && l.idem === params[1],
      );
    }

    if (normalized.includes("from ledger")) {
      const contaId = params[0];
      const limit = Number(params[1] ?? 50);
      return this.tables.ledger
        .filter((l) => l.conta_id === contaId)
        .sort((a, b) => Number(b.criado_em) - Number(a.criado_em))
        .slice(0, Number.isFinite(limit) ? limit : 50);
    }

    if (normalized.includes("from pagamento") && normalized.includes("externo_id")) {
      return this.tables.pagamento.filter((p) => p.externo_id === params[0]);
    }

    if (normalized.includes("from pagamento") && normalized.includes("where id")) {
      return this.tables.pagamento.filter((p) => p.id === params[0]);
    }

    if (normalized.includes("from compra") && normalized.includes("where id")) {
      return this.tables.compra.filter((c) => c.id === params[0]);
    }

    if (normalized.includes("from conta") && normalized.includes("where id")) {
      return this.tables.conta.filter((c) => c.id === params[0]);
    }

    if (normalized.includes("from conta") && normalized.includes("where cnpj")) {
      return this.tables.conta.filter((c) => c.cnpj === params[0]);
    }

    if (normalized.includes("from ia_uso")) {
      return this.tables.ia_uso.filter(
        (r) => r.usuario_id === params[0] && r.dia === params[1],
      );
    }

    if (normalized.includes("from assinatura")) {
      const contaId = params[0];
      return this.tables.assinatura.filter(
        (a) => a.conta_id === contaId && a.status === "ativa",
      );
    }

    return [];
  }

  private run(sql: string, params: unknown[]): void {
    const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

    if (normalized.startsWith("insert into conta")) {
      this.tables.conta.push({
        id: params[0],
        cnpj: params[1],
        razao: params[2],
        plano: params[3] ?? "avulso",
        criada_em: params[4],
      });
      return;
    }
    if (normalized.startsWith("insert into membro")) {
      this.tables.membro.push({
        conta_id: params[0],
        usuario_id: params[1],
        papel: params[2],
        teto_dia_cr: params[3],
      });
      return;
    }
    if (normalized.startsWith("insert into credito_lote")) {
      this.tables.credito_lote.push({
        id: params[0],
        conta_id: params[1],
        origem: params[2],
        inicial: params[3],
        restante: params[4],
        expira_em: params[5],
        pagamento_id: params[6],
      });
      return;
    }
    if (normalized.startsWith("insert into ledger")) {
      const exists = this.tables.ledger.some(
        (l) =>
          l.conta_id === params[1] &&
          l.idem === params[8] &&
          l.lote_id === params[3],
      );
      if (exists) return;
      this.tables.ledger.push({
        id: params[0],
        conta_id: params[1],
        usuario_id: params[2],
        lote_id: params[3],
        delta: params[4],
        tipo: params[5],
        produto: params[6],
        referencia: params[7],
        idem: params[8],
        criado_em: params[9],
      });
      return;
    }
    if (normalized.startsWith("insert into pagamento")) {
      this.tables.pagamento.push({
        id: params[0],
        conta_id: params[1],
        provedor: params[2],
        externo_id: params[3],
        valor_centavos: params[4],
        pacote: params[5],
        status: params[6],
        atualizado_em: params[7],
      });
      return;
    }
    if (normalized.startsWith("update pagamento set status")) {
      const row = this.tables.pagamento.find((p) => p.externo_id === params[2]);
      if (row) {
        row.status = params[0];
        row.atualizado_em = params[1];
      }
      return;
    }
    if (normalized.startsWith("update credito_lote set restante")) {
      const row = this.tables.credito_lote.find((l) => l.id === params[1]);
      if (row) row.restante = params[0];
      return;
    }
    if (normalized.startsWith("insert into compra")) {
      this.tables.compra.push({
        id: params[0],
        conta_id: params[1],
        usuario_id: params[2],
        versao: params[3],
        filtros_json: params[4],
        qtd_leads: params[5],
        creditos: params[6],
        bitmap_key: params[7],
        chaves_json: params[8],
        criada_em: params[9],
      });
      return;
    }
    if (normalized.startsWith("insert into ia_uso")) {
      const existing = this.tables.ia_uso.find(
        (r) => r.usuario_id === params[0] && r.dia === params[1],
      );
      if (existing) existing.perguntas = Number(existing.perguntas) + 1;
      else
        this.tables.ia_uso.push({
          usuario_id: params[0],
          dia: params[1],
          perguntas: 1,
        });
      return;
    }
    if (normalized.startsWith("update ia_uso")) {
      const row = this.tables.ia_uso.find(
        (r) => r.usuario_id === params[1] && r.dia === params[2],
      );
      if (row) row.perguntas = params[0];
      return;
    }
    if (normalized.startsWith("insert into assinatura")) {
      this.tables.assinatura.push({
        id: params[0],
        conta_id: params[1],
        plano: params[2],
        status: params[3],
        criada_em: params[4],
        cancelada_em: null,
      });
      return;
    }
    if (normalized.startsWith("update assinatura set status")) {
      for (const row of this.tables.assinatura) {
        if (row.conta_id === params[2] && row.status === "ativa") {
          row.status = params[0];
          row.cancelada_em = params[1];
        }
      }
      return;
    }
    if (normalized.startsWith("insert into optout")) {
      this.tables.optout = this.tables.optout.filter((o) => o.cnpj !== params[0]);
      this.tables.optout.push({
        cnpj: params[0],
        escopo: params[1],
        pedido_em: params[2],
        canal: params[3],
      });
    }
  }
}

export type AppDb = MemoryDb | D1Database;
