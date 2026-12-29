// Servidor MCP (Streamable HTTP, sem sessão): deixa uma IA consultar, criar e alterar notas fiscais.
// Endereço para conectar: https://<site>/api/mcp?chave=<chave> ou /api/mcp com "Authorization: Bearer <chave>".
import { sql } from "./db.js";
import { autorDoPedido } from "../lib/chaves.js";
import { ErroNota, listarNotas, listarOs, verNota, criarNota, alterarNota } from "../lib/notas.js";

const VERSOES = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCOES = `Controle de Notas Falcon 900 PT-LBM: ordens de serviço (OS) e notas fiscais da aeronave.
Quase toda nota pertence a uma OS. Para lançar uma nota: 1) ache a OS com listar_os (sem_nota: true, pelo prestador, data ou valor); 2) mostre à pessoa a OS e os dados da nota e peça confirmação; 3) chame criar_nota com os_id. Só crie nota avulsa (sem os_id) se a pessoa disser que não há OS.
Se houver mais de uma OS possível, pergunte qual é: o número da OS pode se repetir, então use sempre o os_id.
Ao ler uma nota de foto ou PDF, não invente o que não estiver legível: pergunte. O prestador é quem emitiu a nota, não o tomador.
Datas em AAAA-MM-DD. Valores como número, com ponto nos centavos (1234.56). Não é possível excluir notas por aqui; isso é feito na página.`;

const T = (description, extra = {}) => ({ type: "string", description, ...extra });
const CAMPOS_NOTA = {
  numero: T("Número da nota fiscal, sem série nem código de verificação."),
  data: T("Data de emissão, AAAA-MM-DD."),
  vencimento: T("Data de vencimento, AAAA-MM-DD."),
  valor: { type: "number", description: "Valor total da nota. Ex.: 1234.56" },
  moeda: T("Moeda da nota. Numa OS, precisa ser igual à moeda da OS.", { enum: ["BRL", "USD"] }),
  prestador: T("Só nota avulsa: quem emitiu a nota."),
  local: T("Só nota avulsa: aeroporto ou cidade. Ex.: SBGR · Guarulhos"),
  servicos: { type: "array", items: { type: "string" }, description: "Só nota avulsa: serviços cobrados. Ex.: Hangar, Comissaria." },
  data_servico: T("Só nota avulsa: data do serviço, AAAA-MM-DD."),
  discriminacao: T("Só nota avulsa: descrição dos serviços cobrados."),
  observacao: T("Só nota avulsa: observação interna."),
  permitir_repetida: { type: "boolean", description: "Aceita número igual ao de outra nota do mesmo prestador. Só depois de a pessoa confirmar." }
};
const FILTROS = {
  busca: T("Texto a procurar, sem diferenciar acentos: número, prestador, local ou serviço."),
  de: T("Data inicial, AAAA-MM-DD."), ate: T("Data final, AAAA-MM-DD."),
  limite: { type: "integer", minimum: 1, maximum: 200, description: "Quantos registros trazer (padrão 50)." }
};
const LER = { readOnlyHint: true, openWorldHint: false }, ESCREVER = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const FERRAMENTAS = [
  { name: "listar_notas", title: "Listar notas fiscais", annotations: LER, fazer: a => listarNotas(a),
    description: "Lista as notas fiscais lançadas, das mais novas para as mais antigas, com o total e a soma por moeda. O período usa a data de emissão.",
    propriedades: { ...FILTROS, vencidas: { type: "boolean", description: "Só as vencidas e ainda não pagas." } } },
  { name: "ver_nota", title: "Ver uma nota fiscal", annotations: LER, fazer: a => verNota(a.id),
    description: "Mostra todos os dados de uma nota fiscal.", propriedades: { id: T("Id da nota, como aparece em listar_notas (os:... ou nf:...).") }, obrigatorios: ["id"] },
  { name: "listar_os", title: "Listar ordens de serviço", annotations: LER, fazer: a => listarOs(a),
    description: "Lista as ordens de serviço. Use para achar o os_id da OS a que uma nota pertence. O período usa a data da OS.",
    propriedades: { ...FILTROS, sem_nota: { type: "boolean", description: "Só as OS que ainda não têm nota fiscal lançada." } } },
  { name: "criar_nota", title: "Adicionar nota fiscal", annotations: { ...ESCREVER, idempotentHint: false }, fazer: (a, por) => criarNota(a, por),
    description: "Adiciona uma nota fiscal. Com os_id, lança a nota nessa OS e envia só numero, data, vencimento e valor (o resto vem da OS). Sem os_id, cria uma nota avulsa, que precisa de prestador. Confirme os dados com a pessoa antes.",
    propriedades: { os_id: T("Id da OS (campo os_id de listar_os, não o número da OS)."), ...CAMPOS_NOTA }, obrigatorios: ["numero", "data", "valor"] },
  { name: "alterar_nota", title: "Alterar nota fiscal", annotations: { ...ESCREVER, destructiveHint: true, idempotentHint: true }, fazer: (a, por) => alterarNota(String(a.id || ""), a, por),
    description: "Altera uma nota fiscal que já existe. Envie só os campos que mudam. Em nota de OS, mudam só numero, data, vencimento e valor. Devolve os dados de antes e de depois. Confirme com a pessoa antes.",
    propriedades: { id: T("Id da nota, como aparece em listar_notas."), ...CAMPOS_NOTA }, obrigatorios: ["id"] }
];
const LISTA = FERRAMENTAS.map(({ fazer, propriedades, obrigatorios, ...f }) => ({ ...f, inputSchema: { type: "object", properties: propriedades, required: obrigatorios || [], additionalProperties: false } }));

async function chamar(p, por) {
  const f = FERRAMENTAS.find(x => x.name === p?.name);
  if (!f) throw { code: -32602, message: "Ferramenta desconhecida." };
  const a = p.arguments ?? {};
  if (typeof a !== "object" || Array.isArray(a)) throw { code: -32602, message: "Argumentos inválidos." };
  try { return { content: [{ type: "text", text: JSON.stringify(await f.fazer(a, por)) }] }; }
  catch (e) {
    if (!(e instanceof ErroNota)) console.error(e);
    return { isError: true, content: [{ type: "text", text: e instanceof ErroNota ? e.message : "Erro no servidor. Confira com listar_notas se a mudança foi feita antes de tentar de novo." }] };
  }
}
async function responder(m, por) {
  if (m.method === "initialize") return {
    protocolVersion: VERSOES.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSOES[0],
    capabilities: { tools: {} }, serverInfo: { name: "controle-de-notas-pt-lbm", title: "Controle de Notas PT-LBM", version: "1.0.0" }, instructions: INSTRUCOES
  };
  if (m.method === "ping") return {};
  if (m.method === "tools/list") return { tools: LISTA };
  if (m.method === "tools/call") return chamar(m.params, por);
  throw { code: -32601, message: "Método não suportado." };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const erro = (status, code, message, id = null) => res.status(status).json({ jsonrpc: "2.0", id, error: { code, message } });
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return erro(405, -32000, "Este é o endereço do MCP. Use-o num aplicativo de IA."); }
  if (!sql) return erro(503, -32000, "Banco de dados não configurado no Vercel.");
  try {
    const por = await autorDoPedido(req, true);
    if (!por) return erro(401, -32001, "Chave inválida ou revogada. Gere outra na aba Equipe.");
    let m; try { m = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch { return erro(400, -32700, "JSON inválido."); }
    if (!m || typeof m !== "object" || Array.isArray(m) || m.jsonrpc !== "2.0") return erro(400, -32600, "Pedido inválido.");
    if (m.id === undefined || typeof m.method !== "string") return res.status(202).end(); // notificações não têm resposta
    try { res.status(200).json({ jsonrpc: "2.0", id: m.id, result: await responder(m, por) }); }
    catch (e) { if (!e?.code || typeof e.code !== "number") throw e; erro(200, e.code, e.message, m.id); }
  } catch (e) { console.error(e); erro(500, -32603, "Erro no servidor."); }
}
