// API das notas fiscais para outros sistemas. Precisa de uma chave: "Authorization: Bearer <chave>".
//   GET   /api/notas                 lista (busca, de, ate, vencidas, limite)
//   GET   /api/notas?id=os:abc       uma nota
//   GET   /api/notas?listar=os       ordens de serviço (busca, de, ate, sem_nota, limite)
//   POST  /api/notas                 cria
//   PATCH /api/notas?id=os:abc       altera só os campos enviados
import { sql } from "./db.js";
import { autorDoPedido } from "../lib/chaves.js";
import { ErroNota, listarNotas, listarOs, verNota, criarNota, alterarNota } from "../lib/notas.js";

function corpo(req) {
  let b; try { b = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch { b = null; }
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new ErroNota(400, "Envie os dados da nota em JSON.");
  return b;
}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!sql) return res.status(503).json({ erro: "Banco de dados não configurado no Vercel." });
  try {
    const por = await autorDoPedido(req);
    if (!por) return res.status(401).json({ erro: "Chave inválida ou revogada. Envie o cabeçalho Authorization: Bearer <chave>." });
    const q = req.query || {};
    if (req.method === "GET") return res.status(200).json(q.id ? await verNota(q.id) : q.listar === "os" ? await listarOs(q) : await listarNotas(q));
    if (req.method === "POST") return res.status(201).json(await criarNota(corpo(req), por));
    if (req.method === "PATCH") return res.status(200).json(await alterarNota(String(q.id || ""), corpo(req), por));
    res.setHeader("Allow", "GET, POST, PATCH");
    res.status(405).json({ erro: "Use GET, POST ou PATCH. A API não exclui notas." });
  } catch (e) {
    if (!(e instanceof ErroNota)) console.error(e);
    res.status(e instanceof ErroNota ? e.status : 500).json({ erro: e instanceof ErroNota ? e.message : "Erro no servidor." });
  }
}
