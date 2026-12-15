// Recebe os avisos do Controle Starlink (ver lib/sync.js): uma linha "Extra" de um Relatório de Despesa
// foi criada, alterada ou excluída lá, e aqui a OS ligada a ela é criada, atualizada ou excluída.
// O que é gravado aqui não é avisado de volta, então os dois apps não ficam mandando a mesma mudança um para o outro.
import { sql, iniciar, lerDoc, gravarDoc, resumoOs } from "./db.js";
import { conferirAviso, osDaLinha, dataIso } from "../lib/sync.js";

const N4 = n => String(Number(n) || 0).padStart(4, "0");
const evento = acao => ({ em: new Date().toISOString(), por: "Controle Starlink", acao });
const comHist = (lista, acao) => [...(Array.isArray(lista) ? lista : []), evento(acao)].slice(-150);
const hojeIso = () => new Date().toISOString().slice(0, 10);

async function salvar(op) {
  const id = osDaLinha(op.linha), atual = await lerDoc("solicitacoes", id);
  const d = String(op.d || "").trim().slice(0, 200), e = Math.round((Number(op.e) || 0) * 100) / 100, rel = Number(op.rel) || 0;
  const data = dataIso(op.dt);
  if (!atual) {
    // OS que nasceu aqui e já foi excluída: não volta
    if (!id.startsWith("sl_")) return "ignorada";
    const nova = {
      numero: "000000", data: data || hojeIso(), aeroporto: "", prestador: "", moeda: "BRL",
      valorUnit: 0, valorOs: e, qtd: null, unidade: "un", obs: `Veio do Controle Starlink · Relatório ${N4(rel)}`,
      criado: Date.now(), checklist: d ? [{ t: d, ok: false }] : [], nf: { numero: "", data: "", valor: e },
      starlink: { linha: String(op.linha), rel },
      historico: comHist([], `Criada pelo Controle Starlink (relatório ${N4(rel)})`)
    };
    await gravarDoc("solicitacoes", id, nova);
    return "criada";
  }
  const novo = { ...atual, starlink: { linha: String(op.linha), rel } };
  const mudou = [];
  if (data && data !== atual.data) { novo.data = data; mudou.push("data"); }
  if (e > 0 && e !== Number(atual.valorOs)) {
    // o valor da NF acompanha o da OS, como na página, a não ser que alguém tenha digitado outro valor na NF
    const nfv = Number(atual.nf?.valor) || 0;
    if (!atual.nfValorManual && (!nfv || nfv === (Number(atual.valorOs) || 0))) novo.nf = { ...(atual.nf || {}), valor: e };
    novo.valorOs = e; mudou.push("valor");
  }
  // descrição mudada lá: troca os serviços (só se for diferente do que esta OS já mostra lá)
  if (d && d !== resumoOs(atual)?.d) { novo.checklist = [{ t: d, ok: !!atual.checklist?.[0]?.ok }]; mudou.push("descrição"); }
  if (!mudou.length) return "igual";
  novo.historico = comHist(atual.historico, `Alterada pelo Controle Starlink (${mudou.join(", ")}) · relatório ${N4(rel)}`);
  await gravarDoc("solicitacoes", id, novo);
  return "atualizada";
}

async function apagar(op) {
  const id = osDaLinha(op.linha);
  if (!(await lerDoc("solicitacoes", id))) return "não existia";
  await sql`delete from docs where coll = 'solicitacoes' and id = ${id}`;
  return "excluída";
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST." });
  if (!sql) return res.status(503).json({ erro: "Banco de dados não configurado no Vercel." });
  try {
    const corpo = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const { ops } = conferirAviso(corpo);
    await iniciar();
    const feitos = [];
    for (const op of ops) {
      if (!op || typeof op.linha !== "string" || !op.linha || op.linha.length > 200 || op.linha.includes("/")) { feitos.push("inválida"); continue; }
      feitos.push(op.acao === "apagar" ? await apagar(op) : op.acao === "salvar" ? await salvar(op) : "desconhecida");
    }
    res.status(200).json({ ok: true, feitos });
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ erro: e.status ? e.message : "Erro no servidor." });
  }
}
