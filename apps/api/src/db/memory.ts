/**
 * Banco em memória para testes locais e publish-app (sem D1).
 * Espelha o subconjunto usado pelas rotas da carteira/compras/admin/cotas.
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
    metrica_evento: [],
    metrica_carga: [],
    admin_login_codigo: [],
    admin_sessao: [],
    cota_uso_dia: [],
    busca_evento: [],
    fonte_saude: [],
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

    if (normalized.includes("from pagamento") && normalized.includes("status")) {
      const status = params[0];
      const rows = this.tables.pagamento.filter((p) => p.status === status);
      if (normalized.includes("count(*)") || normalized.includes("sum(valor_centavos)")) {
        return [
          {
            n: rows.length,
            centavos: rows.reduce((a, r) => a + Number(r.valor_centavos ?? 0), 0),
          },
        ];
      }
      return rows;
    }

    if (normalized.includes("from compra") && normalized.includes("where id")) {
      return this.tables.compra.filter((c) => c.id === params[0]);
    }

    if (normalized.includes("from compra") && normalized.includes("sum(qtd_leads)")) {
      return [
        {
          leads: this.tables.compra.reduce((a, c) => a + Number(c.qtd_leads ?? 0), 0),
          creditos: this.tables.compra.reduce((a, c) => a + Number(c.creditos ?? 0), 0),
        },
      ];
    }

    if (normalized.includes("from conta") && normalized.includes("count(*)")) {
      return [{ n: this.tables.conta.length }];
    }

    if (normalized.includes("from conta") && normalized.includes("where id")) {
      return this.tables.conta.filter((c) => c.id === params[0]);
    }

    if (normalized.includes("from conta") && normalized.includes("where cnpj")) {
      return this.tables.conta.filter((c) => c.cnpj === params[0]);
    }

    if (normalized.includes("from ia_uso") && normalized.includes("sum(perguntas)")) {
      const dia = params[0];
      const n = this.tables.ia_uso
        .filter((r) => r.dia === dia)
        .reduce((a, r) => a + Number(r.perguntas ?? 0), 0);
      return [{ n }];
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

    if (normalized.includes("from cota_uso_dia")) {
      return this.tables.cota_uso_dia.filter(
        (r) => r.dia === params[0] && r.recurso === params[1],
      );
    }

    if (normalized.includes("from admin_login_codigo")) {
      return this.tables.admin_login_codigo.filter((r) => r.email === params[0]);
    }

    if (normalized.includes("from admin_sessao")) {
      return this.tables.admin_sessao.filter((r) => r.token_hash === params[0]);
    }

    if (normalized.includes("from busca_evento") && normalized.includes("resultados = 0")) {
      const map = new Map<string, number>();
      for (const b of this.tables.busca_evento) {
        if (Number(b.resultados) === 0) {
          map.set(String(b.query_norm), (map.get(String(b.query_norm)) ?? 0) + 1);
        }
      }
      return [...map.entries()]
        .map(([query_norm, n]) => ({ query_norm, n }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 20);
    }

    if (normalized.includes("from busca_evento") && normalized.includes("group by query_norm")) {
      const map = new Map<string, { n: number; sem: number }>();
      for (const b of this.tables.busca_evento) {
        const k = String(b.query_norm);
        const cur = map.get(k) ?? { n: 0, sem: 0 };
        cur.n += 1;
        if (Number(b.resultados) === 0) cur.sem += 1;
        map.set(k, cur);
      }
      return [...map.entries()]
        .map(([query_norm, v]) => ({ query_norm, n: v.n, sem: v.sem }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 20);
    }

    if (normalized.includes("from fonte_saude")) {
      return this.tables.fonte_saude;
    }

    if (normalized.includes("from metrica_carga") && normalized.includes("where versao")) {
      return this.tables.metrica_carga.filter((m) => m.versao === params[0]);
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
          perguntas: params[2] ?? 1,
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
      return;
    }
    if (normalized.startsWith("insert into cota_uso_dia")) {
      this.tables.cota_uso_dia = this.tables.cota_uso_dia.filter(
        (r) => !(r.dia === params[0] && r.recurso === params[1]),
      );
      this.tables.cota_uso_dia.push({
        dia: params[0],
        recurso: params[1],
        usado: params[2],
      });
      return;
    }
    if (normalized.startsWith("update cota_uso_dia")) {
      const row = this.tables.cota_uso_dia.find(
        (r) => r.dia === params[1] && r.recurso === params[2],
      );
      if (row) row.usado = params[0];
      return;
    }
    if (normalized.startsWith("insert into admin_login_codigo")) {
      this.tables.admin_login_codigo = this.tables.admin_login_codigo.filter(
        (r) => r.email !== params[0],
      );
      this.tables.admin_login_codigo.push({
        email: params[0],
        codigo_hash: params[1],
        expira_em: params[2],
        tentativas: params[3] ?? 0,
      });
      return;
    }
    if (normalized.startsWith("update admin_login_codigo set tentativas")) {
      const row = this.tables.admin_login_codigo.find((r) => r.email === params[1]);
      if (row) row.tentativas = params[0];
      return;
    }
    if (normalized.startsWith("insert into admin_sessao")) {
      this.tables.admin_sessao.push({
        token_hash: params[0],
        email: params[1],
        expira_em: params[2],
        criada_em: params[3],
      });
      return;
    }
    if (normalized.startsWith("insert into busca_evento")) {
      this.tables.busca_evento.push({
        id: params[0],
        dia: params[1],
        query_norm: params[2],
        uf: params[3],
        cnae2: params[4],
        resultados: params[5],
        criado_em: params[6],
      });
      return;
    }
    if (normalized.startsWith("insert into fonte_saude")) {
      this.tables.fonte_saude = this.tables.fonte_saude.filter((f) => f.fonte !== params[0]);
      this.tables.fonte_saude.push({
        fonte: params[0],
        ligado: params[1],
        ultimo_sucesso: params[2],
        bloqueios_429: params[3],
        limite_diario: params[4],
        usado_hoje: params[5],
        motivo_off: params[6],
        atualizado_em: params[7],
      });
      return;
    }
    if (normalized.startsWith("insert into metrica_carga")) {
      this.tables.metrica_carga = this.tables.metrica_carga.filter((m) => m.versao !== params[0]);
      this.tables.metrica_carga.push({
        versao: params[0],
        competencia: params[1],
        gerado_em: params[2],
        payload_json: params[3],
      });
    }
  }
}

export type AppDb = MemoryDb | D1Database;
