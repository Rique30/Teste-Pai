// Ligação entre o Controle de Notas (Teste-Pai) e o Controle Starlink.
// Uma OS do Controle de Notas é a mesma coisa que uma linha "Extra" de um Relatório de Despesa do Starlink:
// quando uma é criada, alterada ou excluída, o servidor avisa o outro app, que faz o mesmo do lado dele.
//
// Os dois servidores conversam por POST em /api/sync, com o corpo { ts, sig, dados }:
//   sig = HMAC-SHA256(SYNC_SEGREDO, ts + "." + JSON.stringify(dados))
// e o aviso só vale por 5 minutos. Sem a mesma senha nos dois sites, nenhum aviso é aceito.
//
// Variáveis na Vercel (iguais nos dois projetos, menos o endereço):
//   SYNC_SEGREDO  senha longa e aleatória, a MESMA nos dois projetos
//   SYNC_URL      endereço do OUTRO app (ex.: https://controle-starlink.vercel.app)
// Sem as duas, a ligação fica desligada e cada app funciona sozinho, como antes.
//
// Ligação pelos ids, sem precisar guardar nada a mais:
//   OS criada no Controle de Notas, id X  ↔  linha do Starlink com id "tp_X"
//   linha criada no Starlink, id Y        ↔  OS do Controle de Notas com id "sl_Y"
// Este arquivo é igual nos dois repositórios.
import crypto from "node:crypto";

const SEGREDO = process.env.SYNC_SEGREDO || "";
const URL_OUTRO = String(process.env.SYNC_URL || "").replace(/\/+$/, "");
const VALIDADE_MS = 5 * 60 * 1000;

export const syncLigado = () => !!(SEGREDO && URL_OUTRO);

export const osDaLinha = linhaId => String(linhaId).startsWith("tp_") ? String(linhaId).slice(3) : "sl_" + linhaId;
export const linhaDaOs = osId => String(osId).startsWith("sl_") ? String(osId).slice(3) : "tp_" + osId;

const assinar = (ts, dados) => crypto.createHmac("sha256", SEGREDO).update(ts + "." + JSON.stringify(dados)).digest("hex");

// confere um aviso recebido; devolve os dados ou lança um erro com status
export function conferirAviso(corpo) {
  const falha = (status, msg) => Object.assign(new Error(msg), { status });
  if (!SEGREDO) throw falha(503, "Ligação entre os apps desligada (falta SYNC_SEGREDO).");
  const ts = Number(corpo?.ts), sig = String(corpo?.sig || ""), dados = corpo?.dados;
  if (!ts || !sig || !dados || typeof dados !== "object") throw falha(400, "Aviso incompleto.");
  if (Math.abs(Date.now() - ts) > VALIDADE_MS) throw falha(401, "Aviso vencido.");
  const certo = assinar(ts, dados);
  if (sig.length !== certo.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(certo))) throw falha(401, "Assinatura inválida.");
  if (!Array.isArray(dados.ops) || dados.ops.length > 200) throw falha(400, "Lista de mudanças inválida.");
  return dados;
}

// avisa o outro app; nunca derruba quem chamou (a gravação local já foi feita)
export async function avisar(ops) {
  if (!syncLigado() || !ops.length) return { ok: true, pulado: true };
  const ts = Date.now(), dados = { ops };
  try {
    const r = await fetch(URL_OUTRO + "/api/sync", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ts, sig: assinar(ts, dados), dados }),
      signal: AbortSignal.timeout(8000)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) console.error("sync: o outro app recusou", r.status, j.erro || "");
    return { ok: r.ok, ...j };
  } catch (e) {
    console.error("sync: falha ao avisar o outro app", e?.message || e);
    return { ok: false };
  }
}

// datas: o Controle de Notas usa AAAA-MM-DD; o Starlink, dd.mm.aa
export const dataStarlink = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "")); return m ? `${m[3]}.${m[2]}.${m[1].slice(2)}` : ""; };
export const dataIso = br => { const m = /^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/.exec(String(br || "").trim()); if (!m) return ""; const a = m[3].length === 2 ? "20" + m[3] : m[3]; return `${a}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; };
