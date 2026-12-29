// Chaves de acesso da IA e de outros sistemas. O administrador cria e revoga na aba Equipe.
// No banco fica só o hash (SHA-256) da chave: ela aparece uma única vez, na criação.
import crypto from "node:crypto";
import { sql, iniciar } from "../api/db.js";

const hash = c => crypto.createHash("sha256").update(c).digest("hex");
export const listarChaves = () => sql`select id, nome, final, por, criado, usado from chaves_ia where revogado is null order by criado desc`;
export async function criarChave(nome, por) {
  const chave = "cnf_" + crypto.randomBytes(32).toString("base64url"), id = crypto.randomUUID();
  await sql`insert into chaves_ia (id, nome, hash, final, por) values (${id}, ${nome}, ${hash(chave)}, ${chave.slice(-4)}, ${por})`;
  return chave;
}
export const revogarChave = id => sql`update chaves_ia set revogado = now() where id = ${id} and revogado is null`;

// confere a chave do pedido: cabeçalho "Authorization: Bearer <chave>" ou, só no MCP, ?chave= no endereço
// (vários aplicativos de IA só aceitam o endereço). Devolve o nome que aparece no histórico, ou null.
export async function autorDoPedido(req, aceitaUrl = false) {
  await iniciar();
  const chave = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""))?.[1] || (aceitaUrl && typeof req.query?.chave === "string" ? req.query.chave : "");
  if (!chave.startsWith("cnf_")) return null;
  const r = await sql`select id, nome from chaves_ia where hash = ${hash(chave)} and revogado is null`;
  if (!r.length) return null;
  await sql`update chaves_ia set usado = now() where id = ${r[0].id} and (usado is null or usado < now() - interval '1 minute')`;
  return "IA · " + r[0].nome;
}
