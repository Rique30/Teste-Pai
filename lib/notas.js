// Regras das notas fiscais para a IA e outros sistemas (usadas pela API /api/notas e pelo MCP /api/mcp).
// Há dois tipos de nota, como na página:
//   "os:<id>"  nota lançada numa OS (fica no campo nf da própria OS)
//   "nf:<id>"  nota da aba Nota Fiscal, avulsa ou vinculada a uma OS (coleção notas)
// Aqui se consulta, cria e altera. Não existe exclusão.
import crypto from "node:crypto";
import { sql } from "../api/db.js";

export class ErroNota extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const falha = (msg, status = 400) => { throw new ErroNota(status, msg); };

// mesmas regras da página (index.html): número com 6 dígitos e 000000 = sem número
const num6 = v => { const t = String(v ?? "").trim(), d = t.replace(/\D/g, ""); return d ? d.padStart(6, "0") : t; };
const numNf = v => /[1-9]/.test(String(v || "")) ? String(v) : "";
const moedaDe = d => d?.moeda === "USD" ? "USD" : "BRL";
const valorNf = os => Number(os.nf?.valor) || (os.nfValorManual ? 0 : Number(os.valorOs) || 0);
const servicosDe = os => (os.checklist || []).map(c => c.t);
const pagamento = os => os?.conf ? "pago" : os?.exec ? "em processo de pagamento" : "aguardando início do processo";
const simples = t => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const hoje = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const evento = (por, acao) => ({ em: new Date().toISOString(), por, acao });
const comHist = (lista, ev) => [...(Array.isArray(lista) ? lista : []), ev].slice(-150);

async function carregar() {
  const r = await sql`select coll, id, data from docs where coll in ('solicitacoes', 'notas')`;
  const os = new Map(), notas = new Map();
  for (const x of r) (x.coll === "notas" ? notas : os).set(x.id, x.data);
  return { os, notas };
}
const verNotaOs = (id, d) => ({
  id: "os:" + id, tipo: "nota da OS", numero: numNf(d.nf?.numero), data: d.nf?.data || "", vencimento: d.nf?.vencimento || "",
  valor: valorNf(d), moeda: moedaDe(d), prestador: d.prestador || "", local: d.aeroporto || "", servicos: servicosDe(d),
  data_servico: d.data || "", observacao: d.obs || "", os_id: id, os_numero: d.numero || "", pagamento: pagamento(d)
});
const verNotaAba = (id, d, os) => ({
  id: "nf:" + id, tipo: d.osId ? "nota vinculada a uma OS" : "nota avulsa", numero: numNf(d.numero), data: d.data || "", vencimento: d.vencimento || "",
  valor: Number(d.valor) || 0, moeda: d.moeda ? moedaDe(d) : moedaDe(os), prestador: d.prestador || "", local: d.aeroporto || "", servicos: d.servicos || [],
  data_servico: d.dataServ || "", discriminacao: d.obs || "", observacao: d.observacao || "", os_id: d.osId || "", os_numero: os?.numero || "", pagamento: os ? pagamento(os) : ""
});
const todasNotas = ({ os, notas }) => [
  ...[...os].filter(([, d]) => numNf(d.nf?.numero)).map(([id, d]) => verNotaOs(id, d)),
  ...[...notas].map(([id, d]) => verNotaAba(id, d, os.get(d.osId)))
];
const temNota = (id, d, notas) => !!numNf(d.nf?.numero) || [...notas.values()].some(n => n.osId === id && numNf(n.numero));

// --- leitura dos filtros e campos ---
function texto(v, nome, max = 300) {
  if (typeof v !== "string") falha(`"${nome}" precisa ser um texto.`);
  if (v.length > max) falha(`"${nome}" passa de ${max} caracteres.`);
  return v.trim();
}
function dia(v, nome) {
  const t = texto(v, nome); if (!t) return "";
  const d = new Date(t + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || isNaN(d) || d.toISOString().slice(0, 10) !== t) falha(`"${nome}" precisa ser uma data real no formato AAAA-MM-DD.`);
  return t;
}
const limitar = v => { const n = Number(v ?? 50); if (!Number.isInteger(n) || n < 1 || n > 200) falha('"limite" precisa ser um número de 1 a 200.'); return n; };
function filtrar(lista, f, campos) {
  const q = f.busca != null ? simples(texto(f.busca, "busca")) : "", de = f.de != null ? dia(f.de, "de") : "", ate = f.ate != null ? dia(f.ate, "ate") : "";
  return lista.filter(x => (!q || simples(campos.map(c => [].concat(x[c] ?? "").join(" ")).join(" ")).includes(q)) && (!de || x.data >= de) && (!ate || (x.data && x.data <= ate)))
    .sort((a, b) => b.data.localeCompare(a.data));
}
const CAMPOS = ["numero", "data", "vencimento", "valor", "moeda", "prestador", "local", "servicos", "data_servico", "discriminacao", "observacao"];
const SO_AVULSA = ["prestador", "local", "servicos", "data_servico", "discriminacao", "observacao"];
function lerCampos(entrada, extras) {
  const c = {};
  for (const [k, v] of Object.entries(entrada)) {
    if (extras.includes(k) || v === undefined || v === null) continue;
    if (!CAMPOS.includes(k)) falha(`Campo desconhecido: "${k.slice(0, 60)}". Campos aceitos: ${CAMPOS.join(", ")}.`);
    if (k === "numero") {
      if (typeof v === "number") c.numero = num6(v); else c.numero = num6(texto(v, k, 60));
      if (!numNf(c.numero)) falha("Informe o número da nota.");
    } else if (k === "valor") {
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 1e10) falha('"valor" precisa ser um número maior que zero, com ponto nos centavos (ex.: 1234.56).');
      c.valor = Math.round(v * 100) / 100;
    } else if (k === "moeda") {
      if (v !== "BRL" && v !== "USD") falha('"moeda" precisa ser BRL ou USD.');
      c.moeda = v;
    } else if (k === "servicos") {
      if (!Array.isArray(v) || v.length > 50) falha('"servicos" precisa ser uma lista de textos.');
      c.servicos = [...new Set(v.map(s => texto(s, k, 200)).filter(Boolean))];
    } else if (["data", "vencimento", "data_servico"].includes(k)) c[k] = dia(v, k);
    else c[k] = texto(v, k, k === "discriminacao" || k === "observacao" ? 5000 : 300);
  }
  return c;
}
// a nota ligada a uma OS usa os dados da OS: aqui só mudam número, datas e valor
function conferirOs(c, os) {
  const fora = SO_AVULSA.filter(k => k in c);
  if (fora.length) falha(`Nesta nota, ${fora.join(", ")} vem da OS ${os.numero || ""} e não pode ser informado aqui. Envie só numero, data, vencimento e valor.`);
  if (c.moeda && c.moeda !== moedaDe(os)) falha(`A OS ${os.numero || ""} está em ${moedaDe(os)} e a nota em ${c.moeda}. Confirme com a pessoa e corrija a moeda da OS na página antes.`);
}
function conferirRepetida(base, numero, prestador, menos) {
  const igual = todasNotas(base).find(n => n.id !== menos && n.numero === numero && simples(n.prestador) === simples(prestador));
  if (igual) falha(`Já existe a nota ${numero} deste prestador (id ${igual.id}${igual.os_numero ? ", OS " + igual.os_numero : ""}). Se for a mesma, use a alteração. Se for outra nota de verdade, envie permitir_repetida: true.`, 409);
}
const mesclarNf = (os, c) => {
  const nf = { numero: "", data: "", valor: 0, ...(os.nf || {}) };
  for (const k of ["numero", "data", "vencimento", "valor"]) if (k in c) nf[k] = c[k];
  return { ...os, nf, ...("valor" in c ? { nfValorManual: c.valor !== (Number(os.valorOs) || 0) } : {}) };
};
const NOMES = { numero: "nº", data: "data", vencimento: "vencimento", valor: "valor", moeda: "moeda", prestador: "prestador", local: "local", servicos: "serviços", data_servico: "data do serviço", discriminacao: "discriminação", observacao: "observação" };
const mostrar = v => Array.isArray(v) ? v.join(", ") : v === "" || v == null ? "vazio" : typeof v === "number" ? v.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split("-").reverse().join("/") : v.length > 80 ? v.slice(0, 80) + "…" : v;
const mudancas = (antes, c) => Object.keys(c).filter(k => JSON.stringify(c[k]) !== JSON.stringify(antes[k]));
const descrever = (antes, c, ks) => ks.map(k => `${NOMES[k]} de ${mostrar(antes[k])} para ${mostrar(c[k])}`).join("; ");

// grava só se ninguém mexeu no registro desde a leitura; se mexeu, lê de novo e refaz a conta
async function trocar(coll, id, calcular) {
  for (let i = 0; i < 4; i++) {
    const base = await carregar(), atual = base[coll === "notas" ? "notas" : "os"].get(id);
    if (!atual) falha(coll === "notas" ? "Nota não encontrada." : "OS não encontrada.", 404);
    const novo = calcular(atual, base);
    if (!novo) return;
    const r = await sql`update docs set data = ${JSON.stringify(novo)}::jsonb, atualizado = now()
      where coll = ${coll} and id = ${id} and data = ${JSON.stringify(atual)}::jsonb returning id`;
    if (r.length) return;
  }
  falha("Outra pessoa está alterando este registro agora. Tente de novo.", 409);
}

// --- operações ---
export async function verNota(id) {
  const [, tipo, chave] = /^(os|nf):(.+)$/.exec(String(id || "")) || falha('Informe o "id" da nota como aparece na lista (ex.: os:abc ou nf:abc).');
  const { os, notas } = await carregar();
  const d = (tipo === "os" ? os : notas).get(chave);
  if (!d || (tipo === "os" && !numNf(d.nf?.numero))) falha("Nota não encontrada.", 404);
  return tipo === "os" ? verNotaOs(chave, d) : verNotaAba(chave, d, os.get(d.osId));
}
export async function listarNotas(f = {}) {
  const limite = limitar(f.limite);
  let l = filtrar(todasNotas(await carregar()), f, ["numero", "os_numero", "prestador", "local", "servicos", "discriminacao"]);
  if (f.vencidas === true || f.vencidas === "true") l = l.filter(n => n.vencimento && n.vencimento < hoje() && n.pagamento !== "pago");
  const soma = m => Math.round(l.filter(n => n.moeda === m).reduce((s, n) => s + n.valor, 0) * 100) / 100;
  return { total: l.length, soma_BRL: soma("BRL"), soma_USD: soma("USD"), notas: l.slice(0, limite) };
}
export async function listarOs(f = {}) {
  const limite = limitar(f.limite), { os, notas } = await carregar();
  let l = [...os].map(([id, d]) => ({
    os_id: id, numero: d.numero || "", data: d.data || "", prestador: d.prestador || "", local: d.aeroporto || "", servicos: servicosDe(d),
    valor: Number(d.valorOs) || 0, moeda: moedaDe(d), tem_nota: temNota(id, d, notas), nota_numero: numNf(d.nf?.numero), pagamento: pagamento(d)
  }));
  if (f.sem_nota === true || f.sem_nota === "true") l = l.filter(o => !o.tem_nota);
  l = filtrar(l, f, ["numero", "prestador", "local", "servicos", "nota_numero"]);
  return { total: l.length, os: l.slice(0, limite) };
}
export async function criarNota(entrada, por) {
  const c = lerCampos(entrada, ["os_id", "permitir_repetida"]), repetida = entrada.permitir_repetida === true;
  for (const k of ["numero", "data", "valor"]) if (!c[k]) falha(`Informe "${k}" para criar a nota.`);
  if (entrada.os_id != null && entrada.os_id !== "") {
    const osId = texto(entrada.os_id, "os_id");
    await trocar("solicitacoes", osId, (os, base) => {
      conferirOs(c, os);
      if (temNota(osId, os, base.notas)) falha(`A OS ${os.numero || ""} já tem nota fiscal. Para corrigir, altere a nota que existe.`, 409);
      if (!repetida) conferirRepetida(base, c.numero, os.prestador);
      return { ...mesclarNf(os, c), historico: comHist(os.historico, evento(por, `Lançou a nota fiscal ${c.numero}`)) };
    });
    return verNota("os:" + osId);
  }
  if (!c.prestador) falha('Informe "prestador" para criar uma nota avulsa, ou "os_id" para lançar a nota numa OS.');
  if (!repetida) conferirRepetida(await carregar(), c.numero, c.prestador);
  const id = "n" + crypto.randomUUID().replace(/-/g, "");
  const d = { numero: c.numero, data: c.data, vencimento: c.vencimento || "", dataServ: c.data_servico || "", aeroporto: c.local || "", prestador: c.prestador, valor: c.valor, moeda: c.moeda || "BRL",
    obs: c.discriminacao || "", observacao: c.observacao || "", servicos: c.servicos || [], osId: "", criado: Date.now(), historico: [evento(por, "Criou a nota fiscal (avulsa)")] };
  await sql`insert into docs (coll, id, data) values ('notas', ${id}, ${JSON.stringify(d)}::jsonb)`;
  return verNota("nf:" + id);
}
const PARA_DOC = { data_servico: "dataServ", local: "aeroporto", discriminacao: "obs" };
export async function alterarNota(id, entrada, por) {
  const antes = await verNota(id), [tipo, chave] = [id.slice(0, 2), id.slice(3)];
  const c = lerCampos(entrada, ["id", "permitir_repetida"]);
  if (!Object.keys(c).length) falha("Informe pelo menos um campo para alterar.");
  if ("data" in c && !c.data) falha('"data" não pode ficar vazia.');
  if (tipo === "nf" && "prestador" in c && !c.prestador) falha('"prestador" não pode ficar vazio.');
  await trocar(tipo === "os" ? "solicitacoes" : "notas", chave, (d, base) => {
    if (tipo === "os") { conferirOs(c, d); if (!numNf(d.nf?.numero)) falha("Nota não encontrada.", 404); }
    const atual = tipo === "os" ? verNotaOs(chave, d) : verNotaAba(chave, d, base.os.get(d.osId)), ks = mudancas(atual, c);
    if (!ks.length) return null;
    if (entrada.permitir_repetida !== true && (ks.includes("numero") || ks.includes("prestador")))
      conferirRepetida(base, c.numero || atual.numero, c.prestador || atual.prestador, id);
    const historico = comHist(d.historico, evento(por, "Alterou a nota fiscal: " + descrever(atual, c, ks)));
    if (tipo === "os") return { ...mesclarNf(d, c), historico };
    return { ...d, ...Object.fromEntries(ks.map(k => [PARA_DOC[k] || k, c[k]])), historico };
  });
  return { antes, depois: await verNota(id) };
}
