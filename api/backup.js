// Backup semanal do Controle de Notas Falcon 900 PT-LBM: a Vercel chama esta rota toda segunda-feira (vercel.json → crons)
// e ela manda por e-mail tudo o que está no banco (OS, notas fiscais, configurações e contas, sem as senhas)
// em JSON, mais um CSV das OS para abrir no Excel.
// Os arquivos anexados (PDFs e fotos das notas) não vão no e-mail, só a lista deles: continuam guardados no banco.
// Só roda com o segredo CRON_SECRET (a Vercel envia sozinha); variáveis do e-mail em lib/email.js.
import { neon } from "@neondatabase/serverless";
import { enviarEmail, faltaConfig, csv, autorizado, dataHoraBR } from "../lib/email.js";

const URL_DB = process.env.HANGAR_DB_URL || process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
const sql = URL_DB ? neon(URL_DB) : null;
// campos de senha e sessão das contas: nunca saem do banco
const CAMPOS_SENHA = ["salt", "iter", "hash", "trocarSenha", "senhaTrocadaEm", "sessaoVer"];
const dataBR = iso => iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "";
const num = v => v == null || v === "" ? "" : String(v).replace(".", ",");
const pagamento = d => d.conf ? "Pago" : d.exec ? "Em processo de pagamento" : "Aguardando início do processo";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!autorizado(req)) return res.status(401).json({ erro: "Não autorizado." });
  if (!sql) return res.status(503).json({ erro: "O banco de dados ainda não está ligado a este site na Vercel." });
  const falta = faltaConfig();
  if (falta.length) return res.status(503).json({ erro: "Falta configurar na Vercel: " + falta.join(", ") });
  try {
    const agora = new Date();
    const docs = await sql`select coll, id, data, atualizado from docs order by coll, id`;
    const anexos = await sql`select id, nome, tipo, tamanho, por, criado from anexos order by criado`;
    const colecoes = {};
    for (const d of docs) {
      const data = { ...d.data };
      if (d.coll === "usuarios") CAMPOS_SENHA.forEach(k => delete data[k]);
      (colecoes[d.coll] ||= []).push({ id: d.id, ...data, _atualizado: d.atualizado });
    }
    const os = (colecoes.solicitacoes || []).sort((a, b) => String(b.data || "").localeCompare(String(a.data || "")));
    const notas = colecoes.notas || [];
    const backup = { sistema: "Controle de Notas Falcon 900 PT-LBM", geradoEm: agora.toISOString(), colecoes, anexos };
    const planilha = csv(
      ["Data da OS", "OS", "Local", "Prestador", "Discriminação", "Qtd.", "Moeda", "Valor da OS", "NF nº", "Data da NF", "Vencimento NF", "Valor NF", "Pagamento", "Observação"],
      os.map(o => [dataBR(o.data), o.numero, o.aeroporto, o.prestador, (o.checklist || []).map(c => c.t).join(", "), num(o.qtd), o.moeda || "BRL", num(o.valorOs),
        o.nf?.numero, dataBR(o.nf?.data), dataBR(o.nf?.vencimento), num(o.nf?.valor), pagamento(o), o.obs])
    );
    const dia = agora.toISOString().slice(0, 10);
    const id = await enviarEmail({
      assunto: `Backup Controle de Notas Falcon 900 PT-LBM · ${dataBR(dia)}`,
      html: `<p>Backup semanal do <b>Controle de Notas Falcon 900 PT-LBM</b>, gerado em ${dataHoraBR(agora)}.</p>
        <ul><li>${os.length} ordens de serviço</li><li>${notas.length} notas fiscais criadas na aba Nota Fiscal</li>
        <li>${(colecoes.usuarios || []).length} contas da equipe (sem as senhas)</li><li>${anexos.length} arquivos anexados (guardados no banco; aqui vai só a lista)</li></ul>
        <p>Anexos deste e-mail: <b>hangar-${dia}.json</b> (cópia completa) e <b>os-${dia}.csv</b> (abre no Excel).</p>`,
      anexos: [{ nome: `hangar-${dia}.json`, texto: JSON.stringify(backup, null, 2) }, { nome: `os-${dia}.csv`, texto: planilha }]
    });
    return res.status(200).json({ ok: true, id, os: os.length, notas: notas.length });
  } catch (e) {
    console.error("backup:", e);
    return res.status(500).json({ erro: "O backup falhou: " + (e.message || "erro desconhecido") });
  }
}
