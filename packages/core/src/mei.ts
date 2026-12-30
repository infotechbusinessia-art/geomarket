import type { SimplesMeiFields } from "./types.js";

/**
 * MEI ativo na data de referência (YYYYMMDD), alinhado ao filtro LGPD Python.
 */
export function isMeiActive(
  simples: SimplesMeiFields,
  refDate: string,
): boolean {
  const opcao = simples.opcao_mei?.toUpperCase() ?? "";
  if (opcao !== "S") {
    return false;
  }

  const dataExclusao = (simples.data_exclusao_mei ?? "").trim();
  if (!dataExclusao || dataExclusao === "00000000") {
    return true;
  }
  if (dataExclusao > refDate) {
    return true;
  }
  return false;
}