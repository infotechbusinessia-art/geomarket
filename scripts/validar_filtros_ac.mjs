import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { A, abrirSegmento } from "../packages/core/src/pacote.ts";
const divisoesDaSecao = (s) => (s === "I" ? ["55", "56"] : []);

const base = "/workspace/geomarket-deploy-run/v7/geomarket-deploy/assets/dados/2026-11";
const br = JSON.parse(readFileSync(`${base}/br.json`, "utf8"));
const cnae = JSON.parse(readFileSync(`${base}/cnae.json`, "utf8"));
const subtipos = JSON.parse(readFileSync(`${base}/subtipos.json`, "utf8"));
const bloco = br.bloco;
const bytes = br.bytes_por_linha;
const hoje = (2026 - 1900) * 12 + 10; // 2026-11

function lerTrecho(uf, ini, tam) {
  const p0 = Math.floor(ini / bloco);
  const p1 = Math.floor((ini + tam - 1) / bloco);
  const partes = [];
  for (let b = p0; b <= p1; b++) {
    const raw = readFileSync(`${base}/l/${uf}/${b}.bin`);
    const s = b === p0 ? ini - p0 * bloco : 0;
    const e = b === p1 ? ini + tam - p1 * bloco : raw.length;
    partes.push(raw.subarray(s, e));
  }
  return Buffer.concat(partes);
}

// Carrega todos os segmentos reais do AC
const subById = new Map(subtipos.subtipos.map((x) => [x.id, x]));
const counts = {
  total_pj: 0,
  total_ei_2135: 0,
  cnae_secao_I: 0,
  cnae_div_56: 0,
  cnae_sub_5611201: 0,
  porte_me: 0,
  porte_epp: 0,
  porte_demais: 0,
  simples_sim: 0,
  simples_nao: 0,
  matriz: 0,
  filial: 0,
  score_excelente: 0,
  score_boa: 0,
  score_regular: 0,
  score_fraca: 0,
  idade_lt1: 0,
  idade_1a3: 0,
  idade_3a5: 0,
  idade_5a10: 0,
  idade_gt10: 0,
  geo_nivel: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  subtipos_alimentacao: {},
};

const divsI = new Set(divisoesDaSecao("I").map(Number));
const idx5611201 = cnae.subs.findIndex(([c]) => c === "5611201");

import { readdirSync } from "node:fs";
for (const arq of readdirSync(`${base}/s/AC`)) {
  const dv = Number(arq.replace(".json", ""));
  const d = JSON.parse(readFileSync(`${base}/s/AC/${arq}`, "utf8"));
  for (let k = 0; k < d.m.length; k++) {
    const z = lerTrecho("AC", d.o[k], d.z[k]);
    const seg = abrirSegmento(inflateSync(z), d.n[k], d.l[k], bytes);
    for (let i = 0; i < seg.n; i++) {
      const a = seg.a[i];
      const pn = Boolean(a & A.pessoaNatural);
      if (pn) {
        counts.total_ei_2135++;
        continue;
      }
      counts.total_pj++;
      if (divsI.has(dv)) counts.cnae_secao_I++;
      if (dv === 56) counts.cnae_div_56++;
      if (seg.s[i] === idx5611201) counts.cnae_sub_5611201++;

      const porte = a & A.porte;
      if (porte === 1) counts.porte_me++;
      else if (porte === 2) counts.porte_epp++;
      else if (porte === 3) counts.porte_demais++;

      if (a & A.simples) counts.simples_sim++;
      else counts.simples_nao++;

      if (a & A.matriz) counts.matriz++;
      else counts.filial++;

      const sc = seg.score[i];
      if (sc >= 80) counts.score_excelente++;
      else if (sc >= 60) counts.score_boa++;
      else if (sc >= 40) counts.score_regular++;
      else counts.score_fraca++;

      const meses = hoje - seg.ab[i];
      if (meses < 12) counts.idade_lt1++;
      else if (meses < 36) counts.idade_1a3++;
      else if (meses < 60) counts.idade_3a5++;
      else if (meses < 120) counts.idade_5a10++;
      else counts.idade_gt10++;

      const niv = a >> 5;
      counts.geo_nivel[niv] = (counts.geo_nivel[niv] || 0) + 1;

      const tId = seg.t[i];
      if (tId && dv === 56) {
        const st = subById.get(tId);
        if (st) counts.subtipos_alimentacao[st.nome] = (counts.subtipos_alimentacao[st.nome] || 0) + 1;
      }
    }
  }
}
console.log(JSON.stringify(counts, null, 2));
